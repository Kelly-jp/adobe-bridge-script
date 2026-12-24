#target bridge

/*
Adobe Bridge 用: JPG / RAW フォルダ間で同名ファイルのレーティングを同期します。

このファイルを Bridge の起動スクリプトとして配置すると、次のメニューを追加します。
Tools > JPGのレーティングを同名RAWに同期
Tools > RAWのレーティングを同名JPGに同期
*/

var SYNC_JPG_RATING_TO_RAW_CONFIG = {
    menuId: "syncJpgRatingToRaw",
    menuLabel: "JPGのレーティングを同名RAWに同期",
    reverseMenuId: "syncRawRatingToJpg",
    reverseMenuLabel: "RAWのレーティングを同名JPGに同期",
    maxReportItems: 20,
    batchSize: 4,
    batchDelayMs: 100,
    xmpNamespace: "http://ns.adobe.com/xap/1.0/"
};

var SYNC_JPG_RATING_TO_RAW_SESSIONS = {};
var SYNC_JPG_RATING_TO_RAW_SESSION_ID = 0;
var SYNC_JPG_RATING_TO_RAW_RUNNING = false;

// 対象拡張子を増やしたい場合は、このリストを編集してください。
// 判定時に小文字化するため、ここは小文字で定義しておけば大文字拡張子にも一致します。
var JPG_EXTENSIONS = [
    "jpg",
    "jpeg"
];

var RAW_EXTENSIONS = [
    "raf",
    "dng",
    "cr2",
    "cr3",
    "nef",
    "arw",
    "orf",
    "rw2",
    "pef",
    "sr2",
    "srf"
];

if (BridgeTalk.appName == "bridge") {
    installMenu();
}

function installMenu() {
    installCommand(
        SYNC_JPG_RATING_TO_RAW_CONFIG.menuId,
        SYNC_JPG_RATING_TO_RAW_CONFIG.menuLabel,
        function () {
            main(createSyncDirection("jpgToRaw"));
        }
    );

    installCommand(
        SYNC_JPG_RATING_TO_RAW_CONFIG.reverseMenuId,
        SYNC_JPG_RATING_TO_RAW_CONFIG.reverseMenuLabel,
        function () {
            main(createSyncDirection("rawToJpg"));
        }
    );
}

function installCommand(menuId, menuLabel, onSelect) {
    var command = null;

    try {
        command = MenuElement.find(menuId);
    } catch (findError) {
        command = null;
    }

    if (command == null) {
        command = MenuElement.create(
            "command",
            menuLabel,
            "at the end of Tools",
            menuId
        );
    }

    command.onSelect = onSelect;
}

function createSyncDirection(directionName) {
    if (directionName == "rawToJpg") {
        return {
            completionLabel: "RAWからJPGへのレーティング同期",
            sourceLabel: "RAW",
            targetLabel: "JPG",
            sourceExtensions: RAW_EXTENSIONS,
            targetExtensions: JPG_EXTENSIONS,
            sourcePrompt: "レーティング元の RAW フォルダを選択してください。",
            targetPrompt: "レーティング反映先の JPG フォルダを選択してください。"
        };
    }

    return {
        completionLabel: "JPGからRAWへのレーティング同期",
        sourceLabel: "JPG",
        targetLabel: "RAW",
        sourceExtensions: JPG_EXTENSIONS,
        targetExtensions: RAW_EXTENSIONS,
        sourcePrompt: "レーティング元の JPG フォルダを選択してください。",
        targetPrompt: "レーティング反映先の RAW フォルダを選択してください。"
    };
}

function main(direction) {
    if (BridgeTalk.appName != "bridge") {
        alert("このスクリプトは Adobe Bridge で実行してください。");
        return;
    }

    if (SYNC_JPG_RATING_TO_RAW_RUNNING) {
        alert("レーティング同期は実行中です。完了後に再実行してください。");
        return;
    }

    SYNC_JPG_RATING_TO_RAW_RUNNING = true;
    var handedOff = false;

    try {
        var sourceFolder = selectSourceFolder(direction);
        if (sourceFolder == null) {
            alert(direction.sourceLabel + "フォルダの選択がキャンセルされたため、処理を中止しました。");
            return;
        }

        var targetFolder = selectTargetFolder(direction, sourceFolder);
        if (targetFolder == null) {
            alert(direction.targetLabel + "フォルダの選択がキャンセルされたため、処理を中止しました。");
            return;
        }

        var sourceFiles = getFilesByExtensions(sourceFolder, direction.sourceExtensions);
        var targetIndex = buildFileIndex(targetFolder, direction.targetExtensions);

        syncRatings(sourceFiles, targetIndex, direction, function (result) {
            sourceFiles = null;
            targetIndex = null;
            SYNC_JPG_RATING_TO_RAW_RUNNING = false;
            result.sourceFolder = sourceFolder;
            result.targetFolder = targetFolder;
            showResult(result);
        });
        handedOff = true;
    } catch (error) {
        alert("処理を続行できないエラーが発生しました。\n\n" + getErrorMessage(error));
    } finally {
        if (!handedOff) {
            SYNC_JPG_RATING_TO_RAW_RUNNING = false;
        }
    }
}

function selectSourceFolder(direction) {
    return selectFolder(direction.sourcePrompt, getCurrentBridgeFolder());
}

function selectTargetFolder(direction, sourceFolder) {
    var startFolder = getCurrentBridgeFolder();

    if (startFolder == null) {
        try {
            if (sourceFolder != null && sourceFolder.parent != null) {
                startFolder = sourceFolder.parent;
            }
        } catch (error) {
            startFolder = null;
        }
    }

    return selectFolder(direction.targetPrompt, startFolder);
}

function getCurrentBridgeFolder() {
    var folder = null;
    var selections;

    try {
        if (app.document != null) {
            folder = getExistingFolderFromPath(app.document.presentationPath);
            if (folder != null) {
                return folder;
            }
        }
    } catch (presentationPathError) {
        folder = null;
    }

    try {
        if (app.document != null && app.document.thumbnail != null) {
            folder = getFolderFromThumbnail(app.document.thumbnail);
            if (folder != null) {
                return folder;
            }
        }
    } catch (thumbnailError) {
        folder = null;
    }

    try {
        if (app.document != null && app.document.selections != null) {
            selections = app.document.selections;
            if (selections.length > 0) {
                folder = getFolderFromThumbnail(selections[0]);
                if (folder != null) {
                    return folder;
                }
            }
        }
    } catch (selectionError) {
        folder = null;
    }

    return null;
}

function getExistingFolderFromPath(path) {
    var folder;

    if (path == null || path == "") {
        return null;
    }

    try {
        folder = new Folder(path);
        if (folder.exists) {
            return folder;
        }
    } catch (error) {
        return null;
    }

    return null;
}

function getFolderFromThumbnail(thumbnail) {
    var spec;
    var folder;

    if (thumbnail == null) {
        return null;
    }

    try {
        spec = thumbnail.spec;

        if (spec instanceof Folder && spec.exists) {
            return spec;
        }

        if (spec instanceof File && spec.parent != null && spec.parent.exists) {
            return spec.parent;
        }
    } catch (specError) {
        spec = null;
    }

    try {
        folder = getExistingFolderFromPath(thumbnail.path);
        if (folder != null) {
            return folder;
        }
    } catch (pathError) {
        folder = null;
    }

    return null;
}

function selectFolder(prompt, startFolder) {
    if (startFolder != null && startFolder.exists) {
        try {
            if (typeof startFolder.selectDlg == "function") {
                return startFolder.selectDlg(prompt);
            }
        } catch (selectDlgError) {
            // 下の Folder.selectDialog() にフォールバックします。
        }

        try {
            if (typeof Folder.selectDialog == "function") {
                return Folder.selectDialog(prompt, startFolder);
            }
        } catch (selectDialogWithStartError) {
            // ExtendScript のバージョンによっては起点フォルダ指定を受け付けません。
        }
    }

    try {
        if (typeof Folder.selectDialog == "function") {
            return Folder.selectDialog(prompt);
        }
    } catch (selectDialogError) {
        return null;
    }

    return null;
}

function getFilesByExtensions(folder, extensions) {
    var files = folder.getFiles(function (item) {
        return item instanceof File && isExtensionAllowed(getExtension(item.name), extensions);
    });

    if (files == null) {
        return [];
    }

    return sortFilesByName(files);
}

function buildFileIndex(folder, extensions) {
    var files = folder.getFiles(function (item) {
        return item instanceof File && isExtensionAllowed(getExtension(item.name), extensions);
    });
    var index = {};
    var i;
    var file;
    var key;

    if (files == null) {
        return index;
    }

    for (i = 0; i < files.length; i++) {
        file = files[i];
        key = getIndexKey(file.name);

        if (!index[key]) {
            index[key] = [];
        }

        index[key].push(file);
    }

    return index;
}

function getBaseName(fileName) {
    var dotIndex = fileName.lastIndexOf(".");

    if (dotIndex <= 0) {
        return fileName;
    }

    return fileName.substring(0, dotIndex);
}

function getExtension(fileName) {
    var dotIndex = fileName.lastIndexOf(".");

    if (dotIndex < 0 || dotIndex == fileName.length - 1) {
        return "";
    }

    return fileName.substring(dotIndex + 1).toLowerCase();
}

function findDuplicateSourceKeys(sourceFiles) {
    var seen = {};
    var duplicates = {};
    var i;
    var key;

    // バッチを開始する前に同期元全体の重複を調べます。File の参照は保持しません。
    for (i = 0; i < sourceFiles.length; i++) {
        key = getIndexKey(sourceFiles[i].name);
        if (seen[key]) {
            duplicates[key] = true;
        } else {
            seen[key] = true;
        }
    }

    return duplicates;
}

function syncRatings(sourceFiles, targetIndex, direction, onComplete) {
    var result = createResult(sourceFiles.length, direction);
    var duplicateSourceKeys = findDuplicateSourceKeys(sourceFiles);
    var session;
    var sessionId;

    if (!canScheduleTasks()) {
        syncRatingsSynchronously(sourceFiles, targetIndex, duplicateSourceKeys, result);
        duplicateSourceKeys = null;
        sourceFiles = null;
        targetIndex = null;
        collectRatingSyncGarbage();
        onComplete(result);
        return;
    }

    sessionId = "ratingSync" + (++SYNC_JPG_RATING_TO_RAW_SESSION_ID);
    session = {
        id: sessionId,
        cursor: 0,
        sourceFiles: sourceFiles,
        targetIndex: targetIndex,
        duplicateSourceKeys: duplicateSourceKeys,
        result: result,
        onComplete: onComplete
    };
    SYNC_JPG_RATING_TO_RAW_SESSIONS[sessionId] = session;
    try {
        if (sourceFiles.length == 0) {
            finishRatingSyncSession(session);
        } else {
            scheduleRatingSyncBatch(session.id);
        }
    } catch (error) {
        releaseRatingSyncSession(session);
        throw error;
    }
}

function canScheduleTasks() {
    return typeof app != "undefined" && app != null && typeof app.scheduleTask == "function";
}

function scheduleRatingSyncBatch(sessionId) {
    app.scheduleTask("processRatingSyncBatch('" + sessionId + "')", SYNC_JPG_RATING_TO_RAW_CONFIG.batchDelayMs, false);
}

function processRatingSyncBatch(sessionId) {
    var session = SYNC_JPG_RATING_TO_RAW_SESSIONS[sessionId];
    var processedCount = 0;

    if (session == null) {
        return;
    }

    try {
        while (session.cursor < session.sourceFiles.length && processedCount < SYNC_JPG_RATING_TO_RAW_CONFIG.batchSize) {
            processRatingSyncFile(session.sourceFiles[session.cursor], session.targetIndex, session.duplicateSourceKeys, session.result);
            session.sourceFiles[session.cursor] = null;
            session.cursor++;
            processedCount++;
        }

        // ファイル処理のスタックが戻ってから、ネイティブオブジェクトの回収を促します。
        collectRatingSyncGarbage();

        // Bridge が更新を処理する時間を挟み、次の予約は1件だけ行います。
        if (session.cursor < session.sourceFiles.length) {
            scheduleRatingSyncBatch(session.id);
        } else {
            finishRatingSyncSession(session);
        }
    } catch (error) {
        releaseRatingSyncSession(session);
        SYNC_JPG_RATING_TO_RAW_RUNNING = false;
        alert("レーティング同期を中断しました。処理済みの更新は保持されます。\n\n" + getErrorMessage(error));
    }
}

function finishRatingSyncSession(session) {
    var onComplete = session.onComplete;
    var result = session.result;

    releaseRatingSyncSession(session);
    collectRatingSyncGarbage();
    onComplete(result);
}

function releaseRatingSyncSession(session) {
    delete SYNC_JPG_RATING_TO_RAW_SESSIONS[session.id];
    session.sourceFiles = null;
    session.targetIndex = null;
    session.duplicateSourceKeys = null;
    session.onComplete = null;
    session.result = null;
}

function collectRatingSyncGarbage() {
    if (typeof $ != "undefined" && typeof $.gc == "function") {
        $.gc();
    }
}

function syncRatingsSynchronously(sourceFiles, targetIndex, duplicateSourceKeys, result) {
    var i;

    for (i = 0; i < sourceFiles.length; i++) {
        processRatingSyncFile(sourceFiles[i], targetIndex, duplicateSourceKeys, result);
        sourceFiles[i] = null;
        if ((i + 1) % SYNC_JPG_RATING_TO_RAW_CONFIG.batchSize == 0) {
            collectRatingSyncGarbage();
        }
    }
    collectRatingSyncGarbage();
}

function processRatingSyncFile(sourceFile, targetIndex, duplicateSourceKeys, result) {
    var key;
    var targetCandidates;
    var targetFile;
    var sourceRating;
    var targetRating;
    var sourceThumbnail;
    var targetThumbnail;
    var errorStage;

    key = getIndexKey(sourceFile.name);

    // 同期元の重複を優先して判定し、いずれの候補も読み書きしません。
    if (duplicateSourceKeys[key]) {
        result.multipleSourceCount++;
        if (result.multipleSourceFiles.length < SYNC_JPG_RATING_TO_RAW_CONFIG.maxReportItems) {
            addReportItem(result.multipleSourceFiles, getDisplayName(sourceFile));
        }
        return;
    }

    targetCandidates = targetIndex[key];

    if (targetCandidates == null || targetCandidates.length == 0) {
        result.notFoundCount++;
        if (result.notFoundFiles.length < SYNC_JPG_RATING_TO_RAW_CONFIG.maxReportItems) {
            addReportItem(result.notFoundFiles, getDisplayName(sourceFile));
        }
        return;
    }

    if (targetCandidates.length > 1) {
        result.multipleCount++;
        if (result.multipleFiles.length < SYNC_JPG_RATING_TO_RAW_CONFIG.maxReportItems) {
            addReportItem(
                result.multipleFiles,
                getDisplayName(sourceFile) + " -> " + joinFileNames(sortFilesByName(targetCandidates))
            );
        }
        return;
    }

    targetFile = targetCandidates[0];

    try {
        errorStage = "同期元のレーティングの読み取り";
        sourceThumbnail = new Thumbnail(sourceFile);
        sourceRating = getThumbnailRating(sourceThumbnail);
        sourceThumbnail = null;
        errorStage = "同期先のレーティングの読み取り";
        targetThumbnail = new Thumbnail(targetFile);
        targetRating = getThumbnailRating(targetThumbnail);

        if (sourceRating == targetRating) {
            result.skippedSameRatingCount++;
            return;
        }

        errorStage = "同期先のレーティングの書き込み";
        setThumbnailRating(targetThumbnail, sourceRating);
        result.updatedCount++;
    } catch (error) {
        result.errorCount++;
        if (result.errorFiles.length < SYNC_JPG_RATING_TO_RAW_CONFIG.maxReportItems) {
            addReportItem(
                result.errorFiles,
                getDisplayName(sourceFile) + " -> " + getDisplayName(targetFile) + ": " + errorStage + ": " + getErrorMessage(error)
            );
        }
    } finally {
        // rating の取得・更新に失敗した場合も Thumbnail を保持しません。
        sourceThumbnail = null;
        targetThumbnail = null;
    }
}

function showResult(result) {
    var lines = [];

    lines.push(result.completionLabel + "が完了しました。");
    lines.push("");
    lines.push("同期元 " + result.sourceLabel + " フォルダ: " + getFolderName(result.sourceFolder));
    lines.push("同期先 " + result.targetLabel + " フォルダ: " + getFolderName(result.targetFolder));
    lines.push("");
    lines.push(result.sourceLabel + "対象ファイル数: " + result.sourceCount);
    lines.push("更新件数: " + result.updatedCount);
    lines.push("同一レーティングのため更新しなかった件数: " + result.skippedSameRatingCount);
    lines.push(result.targetLabel + "が見つからなかった件数: " + result.notFoundCount);
    lines.push("同期元に複数の" + result.sourceLabel + "候補があるためスキップした件数: " + result.multipleSourceCount);
    lines.push("複数" + result.targetLabel + "候補のためスキップした件数: " + result.multipleCount);
    lines.push("エラー件数: " + result.errorCount);

    appendReportSection(lines, result.targetLabel + "が見つからなかったファイル", result.notFoundFiles, result.notFoundCount);
    appendReportSection(lines, "同期元に複数の" + result.sourceLabel + "候補があるためスキップしたファイル", result.multipleSourceFiles, result.multipleSourceCount);
    appendReportSection(lines, "複数" + result.targetLabel + "候補のためスキップしたファイル", result.multipleFiles, result.multipleCount);
    appendReportSection(lines, "エラーが発生したファイル", result.errorFiles, result.errorCount);

    alert(lines.join("\n"));
}

function createResult(sourceCount, direction) {
    return {
        completionLabel: direction.completionLabel,
        sourceLabel: direction.sourceLabel,
        targetLabel: direction.targetLabel,
        sourceCount: sourceCount,
        updatedCount: 0,
        skippedSameRatingCount: 0,
        notFoundCount: 0,
        multipleSourceCount: 0,
        multipleCount: 0,
        errorCount: 0,
        notFoundFiles: [],
        multipleSourceFiles: [],
        multipleFiles: [],
        errorFiles: [],
        sourceFolder: null,
        targetFolder: null
    };
}

function getIndexKey(fileName) {
    // OS 差異を避けるため、ベースファイル名は大文字小文字を区別せず照合します。
    return "key:" + getBaseName(fileName).toLowerCase();
}

function isExtensionAllowed(extension, extensionList) {
    var i;
    var normalized = extension.toLowerCase();

    for (i = 0; i < extensionList.length; i++) {
        if (normalized == extensionList[i].toLowerCase()) {
            return true;
        }
    }

    return false;
}

function getThumbnailRating(thumbnail) {
    var rating = thumbnail.rating;

    if (rating === undefined || rating === null || rating === "") {
        rating = getThumbnailMetadataRating(thumbnail);
    }

    return normalizeRating(rating);
}

function getThumbnailMetadataRating(thumbnail) {
    // 読み取り失敗を未評価と扱うと、同期先の評価を誤って消してしまいます。
    var metadata = thumbnail.synchronousMetadata;

    if (metadata == null || typeof metadata != "object") {
        throw new Error("レーティングのメタデータを取得できませんでした。");
    }

    metadata.namespace = SYNC_JPG_RATING_TO_RAW_CONFIG.xmpNamespace;
    return metadata.Rating;
}

function setThumbnailRating(thumbnail, rating) {
    // rating が 0 の場合も代入します。0 は「未評価」であり同期対象です。
    thumbnail.rating = rating;
}

function normalizeRating(rating) {
    var normalized;
    var decimal;
    var whole;
    var fraction;
    var nonzeroFraction;

    // XMP の Rating プロパティが存在しないときだけ未評価として扱います。
    if (rating === undefined) {
        return 0;
    }

    if (typeof rating == "number") {
        normalized = rating;
    } else if (typeof rating == "string") {
        // XMP Real は符号付き十進数です。Number() の暗黙変換は使いません。
        decimal = /^([+-]?)([0-9]*)(?:\.([0-9]+))?$/.exec(rating);
        if (decimal == null || decimal[0] !== rating || (decimal[2] == "" && !decimal[3])) {
            throw new Error("レーティング値が不正です。");
        }
        // 浮動小数点変換で範囲外の値が 0・5・-1 に丸められることも防ぎます。
        whole = decimal[2].replace(/^0+/, "") || "0";
        fraction = decimal[3] || "";
        nonzeroFraction = /[1-9]/.test(fraction);
        if (decimal[1] == "-") {
            if ((whole != "0" && whole != "1") || nonzeroFraction) {
                throw new Error("レーティング値が範囲外です。");
            }
        } else if (whole.length > 1 || Number(whole) > 5 || (whole == "5" && nonzeroFraction)) {
            throw new Error("レーティング値が範囲外です。");
        }
        normalized = Number(rating);
        if (normalized === 0 && nonzeroFraction) {
            throw new Error("レーティング値を正確に変換できませんでした。");
        }
    } else {
        throw new Error("レーティング値が不正です。");
    }

    if (!isFinite(normalized) || (normalized != -1 && (normalized < 0 || normalized > 5))) {
        throw new Error("レーティング値が範囲外です。");
    }

    return normalized === 0 ? 0 : normalized;
}

function addReportItem(items, value) {
    if (items.length < SYNC_JPG_RATING_TO_RAW_CONFIG.maxReportItems) {
        items.push(value);
    }
}

function appendReportSection(lines, title, items, totalCount) {
    var i;
    var omittedCount;

    if (totalCount <= 0 || items.length == 0) {
        return;
    }

    lines.push("");
    lines.push(title + "（先頭 " + items.length + " 件）:");

    for (i = 0; i < items.length; i++) {
        lines.push("- " + items[i]);
    }

    omittedCount = totalCount - items.length;
    if (omittedCount > 0) {
        lines.push("...ほか " + omittedCount + " 件");
    }
}

function sortFilesByName(files) {
    var entries = [];
    var i;

    // 比較のたびに URI デコードと小文字化を繰り返さないようにします。
    for (i = 0; i < files.length; i++) {
        entries.push({ file: files[i], name: getDisplayName(files[i]).toLowerCase(), order: i });
    }

    entries.sort(function (left, right) {
        if (left.name < right.name) {
            return -1;
        }
        if (left.name > right.name) {
            return 1;
        }
        return left.order - right.order;
    });

    for (i = 0; i < entries.length; i++) {
        files[i] = entries[i].file;
    }

    return files;
}

function joinFileNames(files) {
    var names = [];
    var i;

    for (i = 0; i < files.length; i++) {
        names.push(getDisplayName(files[i]));
    }

    return names.join(", ");
}

function getDisplayName(file) {
    try {
        return decodeURI(file.name);
    } catch (error) {
        return file.name;
    }
}

function getFolderName(folder) {
    if (folder == null) {
        return "";
    }

    try {
        return folder.fsName;
    } catch (error) {
        return folder.toString();
    }
}

function getErrorMessage(error) {
    if (error == null) {
        return "不明なエラー";
    }

    if (error.message) {
        return error.message;
    }

    return error.toString();
}
