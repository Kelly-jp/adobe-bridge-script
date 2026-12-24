const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync(require('node:path').join(__dirname, '../sync-jpg-rating-to-raw.jsx'), 'utf8').replace(/^#target bridge\s*/, '');

function setup(scheduled = true) {
    const queue = [], alerts = [], writes = [], thumbnails = [];
    function File(name, rating) { this.name = name; this.value = rating; }
    function Folder() {}
    function Thumbnail(file) {
        thumbnails.push(file);
        Object.defineProperty(this, 'rating', {
            get() { if (file.readError) throw new Error('read failed'); return file.value; },
            set(value) { if (file.writeError) throw new Error('write failed'); writes.push([file.name, value]); file.value = value; }
        });
        Object.defineProperty(this, 'synchronousMetadata', {
            get() { if (file.metadataError) throw new Error('metadata failed'); return file.metadata; }
        });
    }
    const context = vm.createContext({ File, Folder, Thumbnail, BridgeTalk: { appName: 'test' }, app: {}, alert: value => alerts.push(value) });
    if (scheduled) context.app.scheduleTask = body => queue.push(body);
    vm.runInContext(script, context);
    context.BridgeTalk.appName = 'bridge';
    function run(source, target, direction = 'jpgToRaw') {
        context.selectSourceFolder = () => ({ getFiles: filter => source.filter(filter) });
        context.selectTargetFolder = () => ({ getFiles: filter => target.filter(filter) });
        context.main(context.createSyncDirection(direction));
    }
    function drain() { while (queue.length) { assert.equal(queue.length, 1); vm.runInContext(queue.shift(), context); } }
    return { context, File, queue, alerts, writes, thumbnails, run, drain };
}

test('single queued batch, cross-direction lock, thumbnail reuse and rerun', () => {
    const h = setup();
    const source = Array.from({ length: 19 }, (_, i) => new h.File(`${i}.jpg`, 3));
    const target = source.map((_, i) => new h.File(`${i}.raf`, 0));
    h.run(source, target);
    assert.equal(h.queue.length, 1);
    h.context.main(h.context.createSyncDirection('rawToJpg'));
    assert.match(h.alerts[0], /実行中/);
    assert.equal(h.queue.length, 1);
    h.drain();
    assert.equal(h.writes.length, 19);
    assert.equal(h.thumbnails.length, 38);
    assert.equal(h.context.SYNC_JPG_RATING_TO_RAW_RUNNING, false);
    assert.equal(Object.keys(h.context.SYNC_JPG_RATING_TO_RAW_SESSIONS).length, 0);
    h.run(source, target); h.drain();
    assert.equal(h.writes.length, 19);
    assert.match(h.alerts.at(-1), /同一レーティングのため更新しなかった件数: 19/);
});

for (const scheduled of [false, true]) {
    test(`results and per-file failures (scheduled=${scheduled})`, () => {
        const h = setup(scheduled);
        const source = ['zero', 'same', 'missing', 'duplicate', 'read', 'metadata', 'write', 'last'].map(name => new h.File(`${name}.JPG`, name === 'zero' ? 0 : 4));
        source[4].readError = true;
        source[5].value = undefined; source[5].metadataError = true;
        const target = ['zero', 'same', 'duplicate', 'duplicate', 'read', 'metadata', 'write', 'last'].map((name, i) => new h.File(`${name}.${i === 3 ? 'dng' : 'RAF'}`, name === 'same' ? 4 : 2));
        target[6].writeError = true;
        h.run(source, target); h.drain();
        assert.deepEqual(h.writes, [['last.RAF', 4], ['zero.RAF', 0]]);
        const result = h.alerts.at(-1);
        for (const text of ['更新件数: 2', '同一レーティングのため更新しなかった件数: 1', '見つからなかった件数: 1', 'スキップした件数: 1', 'エラー件数: 3']) assert.ok(result.includes(text), text);
        assert.equal(h.context.SYNC_JPG_RATING_TO_RAW_RUNNING, false);
    });
}

test('cancellation and initial scheduling failure release lock', () => {
    const h = setup();
    h.context.selectSourceFolder = () => null;
    h.context.main(h.context.createSyncDirection('jpgToRaw'));
    assert.equal(h.context.SYNC_JPG_RATING_TO_RAW_RUNNING, false);
    h.context.app.scheduleTask = () => { throw new Error('schedule failed'); };
    h.run([new h.File('a.jpg', 3)], [new h.File('a.raf', 0)]);
    assert.match(h.alerts.at(-1), /schedule failed/);
    assert.equal(h.context.SYNC_JPG_RATING_TO_RAW_RUNNING, false);
    assert.equal(Object.keys(h.context.SYNC_JPG_RATING_TO_RAW_SESSIONS).length, 0);
});

test('rescheduling failure keeps completed writes and permits retry', () => {
    const h = setup();
    const source = Array.from({ length: 9 }, (_, i) => new h.File(`${i}.jpg`, 5));
    const target = source.map((_, i) => new h.File(`${i}.raf`, 0));
    h.run(source, target);
    h.context.app.scheduleTask = () => { throw new Error('schedule failed'); };
    h.drain();
    assert.equal(h.writes.length, h.context.SYNC_JPG_RATING_TO_RAW_CONFIG.batchSize);
    assert.match(h.alerts.at(-1), /中断/);
    assert.equal(h.context.SYNC_JPG_RATING_TO_RAW_RUNNING, false);
    assert.equal(Object.keys(h.context.SYNC_JPG_RATING_TO_RAW_SESSIONS).length, 0);
});

test('batches yield, collect garbage and release processed source references', () => {
    const h = setup();
    const delays = [];
    let collections = 0;
    h.context.$ = { gc() { collections++; } };
    h.context.app.scheduleTask = (body, delay, repeat) => {
        delays.push(delay);
        assert.equal(repeat, false);
        h.queue.push(body);
    };
    const source = Array.from({ length: 1001 }, (_, i) => new h.File(`${i}.jpg`, 3));
    h.run(source, source.map((_, i) => new h.File(`${i}.raf`, 0)));
    const session = Object.values(h.context.SYNC_JPG_RATING_TO_RAW_SESSIONS)[0];
    vm.runInContext(h.queue.shift(), h.context);
    assert.equal(h.writes.length, 4);
    assert.equal(collections, 1);
    assert.ok(session.sourceFiles.slice(0, session.cursor).every(file => file === null));
    assert.ok(session.sourceFiles[session.cursor] instanceof h.File);
    let completed = false;
    const originalComplete = session.onComplete;
    session.onComplete = result => {
        for (const key of ['sourceFiles', 'targetIndex', 'duplicateSourceKeys', 'onComplete', 'result']) assert.equal(session[key], null);
        completed = true;
        originalComplete(result);
    };
    h.drain();
    assert.equal(completed, true);
    assert.equal(h.writes.length, 1001);
    assert.equal(delays.length, 251);
    assert.ok(delays.every(delay => delay >= 100));
    assert.equal(collections, 252);
});

test('synchronous execution collects garbage with per-file failures', () => {
    const h = setup(false);
    let collections = 0;
    h.context.$ = { gc() { collections++; } };
    const source = Array.from({ length: 9 }, (_, i) => new h.File(`${i}.jpg`, 5));
    source[0].readError = true;
    h.run(source, source.map((_, i) => new h.File(`${i}.raf`, 0)));
    assert.equal(h.writes.length, 8);
    assert.equal(collections, 4);
    assert.match(h.alerts.at(-1), /エラー件数: 1/);
});

test('interrupted batches release session references', () => {
    const h = setup();
    const source = Array.from({ length: 5 }, (_, i) => new h.File(`${i}.jpg`, 5));
    h.run(source, source.map((_, i) => new h.File(`${i}.raf`, 0)));
    const session = Object.values(h.context.SYNC_JPG_RATING_TO_RAW_SESSIONS)[0];
    h.context.app.scheduleTask = () => { throw new Error('schedule failed'); };
    h.drain();
    for (const key of ['sourceFiles', 'targetIndex', 'duplicateSourceKeys', 'onComplete', 'result']) assert.equal(session[key], null);
    assert.match(h.alerts.at(-1), /schedule failed/);
});

test('empty input completes without scheduling', () => {
    const h = setup(); h.run([], []);
    assert.equal(h.queue.length, 0);
    assert.match(h.alerts.at(-1), /対象ファイル数: 0/);
    assert.equal(h.context.SYNC_JPG_RATING_TO_RAW_RUNNING, false);
});

test('target cancellation releases lock and metadata fallback supports reverse sync', () => {
    const h = setup();
    h.context.selectSourceFolder = () => ({});
    h.context.selectTargetFolder = () => null;
    h.context.main(h.context.createSyncDirection('rawToJpg'));
    assert.equal(h.context.SYNC_JPG_RATING_TO_RAW_RUNNING, false);
    const raw = new h.File('a.RAF', undefined); raw.metadata = { Rating: '5' };
    const jpg = new h.File('A.jpeg', 0);
    h.context.selectSourceFolder = () => ({ getFiles: filter => [raw].filter(filter) });
    h.context.selectTargetFolder = () => ({ getFiles: filter => [jpg].filter(filter) });
    h.context.main(h.context.createSyncDirection('rawToJpg')); h.drain();
    assert.deepEqual(h.writes, [['A.jpeg', 5]]);
});

test('missing metadata is an error while an absent Rating property is unrated', () => {
    const h = setup(false);
    const broken = new h.File('broken.jpg', undefined);
    const unrated = new h.File('unrated.jpg', undefined); unrated.metadata = {};
    h.run([broken, unrated], [new h.File('broken.raf', 5), new h.File('unrated.raf', 5)]);
    assert.deepEqual(h.writes, [['unrated.raf', 0]]);
    assert.match(h.alerts.at(-1), /エラー件数: 1/);
});


function captureResult(h) {
    let result;
    const originalShowResult = h.context.showResult;
    h.context.showResult = value => { result = value; originalShowResult(value); };
    return () => result;
}

function assertResultTotal(result) {
    assert.equal(result.sourceCount, result.updatedCount + result.skippedSameRatingCount +
        result.notFoundCount + result.multipleSourceCount + result.multipleCount + result.errorCount);
}

for (const scheduled of [false, true]) {
    for (const direction of ['jpgToRaw', 'rawToJpg']) {
        test(`all duplicate source candidates are skipped (${direction}, scheduled=${scheduled})`, () => {
            const h = setup(scheduled);
            h.context.SYNC_JPG_RATING_TO_RAW_CONFIG.batchSize = 1;
            const collect = captureResult(h);
            const [ext1, ext2, targetExt, targetExt2] = direction === 'jpgToRaw' ?
                ['jpg', 'jpeg', 'raf', 'dng'] : ['raf', 'dng', 'jpg', 'jpeg'];
            const source = [
                new h.File(`Dupe.${ext1}`, 1), new h.File(`dupe.${ext2.toUpperCase()}`, 5),
                new h.File(`equal.${ext1}`, 2), new h.File(`EQUAL.${ext2}`, 2),
                new h.File(`both.${ext1}`, 1), new h.File(`BOTH.${ext2}`, 5),
                new h.File(`absent.${ext1}`, 1), new h.File(`ABSENT.${ext2}`, 5),
                new h.File(`unique.${ext1}`, 3), new h.File(`targetdupe.${ext1}`, 4),
                new h.File(`missing.${ext1}`, 4), new h.File(`same.${ext1}`, 4)
            ];
            const target = [
                new h.File(`DUPE.${targetExt}`, 4), new h.File(`equal.${targetExt}`, 4),
                new h.File(`both.${targetExt}`, 4), new h.File(`BOTH.${targetExt2}`, 4),
                new h.File(`unique.${targetExt}`, 0),
                new h.File(`targetdupe.${targetExt}`, 1), new h.File(`targetdupe.${targetExt2}`, 1),
                new h.File(`same.${targetExt}`, 4)
            ];
            const original = source.map(file => file.value);
            h.run(source, target, direction); h.drain();
            assert.deepEqual(h.writes, [[`unique.${targetExt}`, 3]]);
            assert.deepEqual(source.map(file => file.value), original);
            assert.deepEqual(target.map(file => file.value), [4, 4, 4, 4, 3, 1, 1, 4]);
            assert.equal(h.thumbnails.length, 4); // duplicate candidates are not read
            const result = collect();
            assert.equal(result.multipleSourceCount, 8);
            assert.equal(result.multipleCount, 1);
            assert.equal(result.notFoundCount, 1);
            assert.equal(result.updatedCount, 1);
            assert.equal(result.skippedSameRatingCount, 1);
            assert.equal(result.errorCount, 0);
            assertResultTotal(result);
            assert.match(h.alerts.at(-1), /同期元に複数の.+候補があるためスキップした件数: 8/);
            assert.equal(h.context.SYNC_JPG_RATING_TO_RAW_RUNNING, false);
        });
    }
}

test('source duplicate reports are bounded and count all skipped files', () => {
    const h = setup();
    const collect = captureResult(h);
    const sources = [], targets = [];
    for (let i = 0; i < 25; i++) {
        sources.push(new h.File(`a${i}.jpg`, 1), new h.File(`A${i}.jpeg`, 5));
        targets.push(new h.File(`a${i}.raf`, 4));
    }
    h.run(sources, targets); h.drain();
    const result = collect();
    assert.equal(result.multipleSourceCount, 50);
    assert.equal(result.multipleSourceFiles.length, 20);
    assert.equal(h.writes.length, 0);
    assertResultTotal(result);
    assert.match(h.alerts.at(-1), /ほか 30 件/);
});

const invalidRatings = [NaN, Infinity, -Infinity, -0.5, -2, 5.1, 99,
    'invalid', ' ', '\t', '0x1', '0b1', '1e0', '1junk', '1\n', true, false,
    [], [2], {}, '+', '-', '.', '5.', '5.0000000000000000001', '-1.0000000000000000001',
    '-0.0000000000000000001', '.' + '0'.repeat(400) + '1'];

for (const scheduled of [false, true]) {
    test(`malformed source ratings never clear or change targets (scheduled=${scheduled})`, () => {
        const h = setup(scheduled);
        const collect = captureResult(h);
        const source = invalidRatings.map((rating, i) => new h.File(`${i}.jpg`, rating));
        const target = invalidRatings.map((_, i) => new h.File(`${i}.raf`, 4));
        h.run(source, target); h.drain();
        assert.deepEqual(h.writes, []);
        assert.ok(target.every(file => file.value === 4));
        assert.deepEqual(source.map(file => file.value), invalidRatings);
        assert.equal(collect().errorCount, source.length);
        assertResultTotal(collect());
        assert.match(h.alerts.at(-1), /同期元のレーティングの読み取り/);
        assert.equal(h.thumbnails.length, source.length);
    });

    test(`malformed target ratings are not overwritten (scheduled=${scheduled})`, () => {
        const h = setup(scheduled);
        const collect = captureResult(h);
        const source = invalidRatings.map((_, i) => new h.File(`${i}.RAF`, 0));
        const target = invalidRatings.map((rating, i) => new h.File(`${i}.jpeg`, rating));
        h.run(source, target, 'rawToJpg'); h.drain();
        assert.deepEqual(h.writes, []);
        assert.deepEqual(target.map(file => file.value), invalidRatings);
        assert.equal(collect().errorCount, target.length);
        assertResultTotal(collect());
        assert.match(h.alerts.at(-1), /同期先のレーティングの読み取り/);
    });
}

test('missing thumbnail rating falls back; absent XMP Rating is zero but invalid metadata is not', () => {
    const h = setup(false);
    const collect = captureResult(h);
    const cases = [
        [undefined, {}, 0], [null, { Rating: '2.5' }, 2.5], ['', { Rating: '-1' }, -1],
        [undefined, { Rating: null }, undefined], [null, { Rating: '' }, undefined],
        ['', { Rating: '  ' }, undefined], [undefined, { Rating: 'garbage' }, undefined],
        [null, { Rating: 6 }, undefined], [undefined, undefined, undefined],
        [undefined, false, undefined], [undefined, 0, undefined], [undefined, 'broken', undefined]
    ];
    const source = cases.map(([value, metadata], i) => {
        const file = new h.File(`${i}.jpg`, value); file.metadata = metadata; return file;
    });
    const target = cases.map((_, i) => new h.File(`${i}.raf`, 4));
    h.run(source, target);
    assert.deepEqual(h.writes, [['0.raf', 0], ['1.raf', 2.5], ['2.raf', -1]]);
    assert.deepEqual(target.map(file => file.value), [0, 2.5, -1, 4, 4, 4, 4, 4, 4, 4, 4, 4]);
    assert.equal(collect().errorCount, 9);
    assertResultTotal(collect());
});

test('valid XMP Real ratings, explicit zero and rejection still synchronize', () => {
    const h = setup();
    const collect = captureResult(h);
    const values = [0, '-0.0', -1, '-1.000', 1, 2, 2.5, '2.5', '.5', '+3', '0005.000', 5];
    const expected = [0, 0, -1, -1, 1, 2, 2.5, 2.5, 0.5, 3, 5, 5];
    const sources = values.map((rating, i) => new h.File(`${i}.jpg`, rating));
    const targets = values.map((_, i) => new h.File(`${i}.raf`, 4));
    h.run(sources, targets); h.drain();
    assert.deepEqual(targets.map(file => file.value), expected);
    assert.deepEqual(sources.map(file => file.value), values);
    assert.equal(collect().updatedCount, values.length);
    assertResultTotal(collect());
    h.run(sources, targets); h.drain();
    assert.equal(h.writes.length, values.length);
    assert.equal(collect().skippedSameRatingCount, values.length);
    assertResultTotal(collect());
});
