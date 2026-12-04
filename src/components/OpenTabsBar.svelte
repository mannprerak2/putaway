<script module>
    let persistedSelectedWindowId = null;
    let persistedGroupDepth = undefined; // undefined = read default from settings, null = ungrouped, 0+ = depth
    let persistedCollapsedGroups = new Set();
    let persistedDuplicatesOnly = false;
</script>

<script>
    import { onMount, onDestroy, getContext } from "svelte";
    import { fade } from "svelte/transition";
    import TabTile from "./tiles/TabTile.svelte";
    import EmptyTabTile from "./tiles/EmptyTabTile.svelte";
    import { deo, dragActive, dragType, collectionsReloadTrigger } from "./../stores/stores.js";
    import {
        setlastNewTabOperationTimeNow,
        saveTabHook,
        getDefaultOpenTabsGroupDepth,
    } from "../services/hooks.js";
    import {
        getMaxPathDepth,
        formatGroupDepthLabel,
        groupTabsByDepth,
        getDuplicateTabStats,
    } from "../services/tabGrouping.js";
    const { open } = getContext("simple-modal");
    import SaveSessionModal from "./modals/SaveSessionModal.svelte";
    import CloseTabsModal from "./modals/CloseTabsModal.svelte";

    if (persistedGroupDepth === undefined) {
        persistedGroupDepth = getDefaultOpenTabsGroupDepth();
    }

    let allTabs = $state([]);
    let windows = $state([]);
    let tabGroups = $state([]);
    let currentWindowId = $state(null);
    let selectedWindowId = $state(persistedSelectedWindowId);
    let searchOpenTabsText = $state("");
    let groupDepth = $state(persistedGroupDepth);
    let collapsedGroups = $state(new Set(persistedCollapsedGroups));
    let duplicatesOnly = $state(persistedDuplicatesOnly);
    let draggingGroupKey = $state(null);

    const isGroupingEnabled = $derived(groupDepth !== null);

    const loadWindowsAndTabs = () => {
        chrome.windows.getCurrent({ populate: false }, (currentWin) => {
            currentWindowId = currentWin.id;
            if (persistedSelectedWindowId === null) {
                persistedSelectedWindowId = currentWin.id;
            }
            selectedWindowId = persistedSelectedWindowId;

            chrome.windows.getAll({ populate: true }, (allWindows) => {
                windows = allWindows.filter((w) => w.type === "normal");

                const selectedWinExists = windows.some((w) => w.id === persistedSelectedWindowId);
                if (!selectedWinExists) {
                    persistedSelectedWindowId = currentWin.id;
                }
                selectedWindowId = persistedSelectedWindowId;

                const selectedWin = windows.find((w) => w.id === persistedSelectedWindowId);
                if (selectedWin) {
                    allTabs = selectedWin.tabs.filter((tab) => tab.url !== "chrome://newtab/");
                    chrome.tabGroups.query({ windowId: persistedSelectedWindowId }, (groups) => {
                        tabGroups = groups;
                    });
                } else {
                    allTabs = [];
                    tabGroups = [];
                }
            });
        });
    };

    onMount(() => {
        loadWindowsAndTabs();
    });

    const closeTabIds = async (idsToClose) => {
        if (!idsToClose || idsToClose.length === 0) return;
        const idSet = new Set(idsToClose);
        allTabs = allTabs.filter((t) => !idSet.has(t.id));
        setlastNewTabOperationTimeNow();
        try {
            await chrome.tabs.remove(idsToClose);
        } catch (err) {
            console.error("Failed to remove tabs:", err);
        }
    };

    const unsubsribe = deo.subscribe((obj) => {
        if (obj.source[0] == "t") {
            if (obj.target[0] == "i") {
                if (obj.ctrl && obj.sourceObj) {
                    // only close tab if ctrl/alt was held by user
                    closeTabIds([obj.sourceObj.id]);
                }
            } else if (obj.target[0] == "t") {
                if (searchOpenTabsText.trim() !== "" || isGroupingEnabled || duplicatesOnly || !obj.sourceObj) return;
                const dragIndex = allTabs.findIndex((t) => t.id === obj.sourceObj.id);
                const dropIndex = parseInt(obj.target.substring(1));
                if (dragIndex === -1 || Number.isNaN(dropIndex)) return;

                if (dragIndex >= dropIndex) {
                    setlastNewTabOperationTimeNow();
                    chrome.tabs.move(obj.sourceObj.id, { index: dropIndex });
                    allTabs.splice(dropIndex, 0, obj.sourceObj);
                    allTabs.splice(dragIndex + 1, 1);
                } else {
                    setlastNewTabOperationTimeNow();
                    chrome.tabs.move(obj.sourceObj.id, {
                        index: dropIndex - 1,
                    });
                    allTabs.splice(dropIndex, 0, obj.sourceObj);
                    allTabs.splice(dragIndex, 1);
                }
            } else if (obj.target == "delete" && obj.sourceObj) {
                closeTabIds([obj.sourceObj.id]);
            }
        } else if (obj.source[0] == "g" && Array.isArray(obj.sourceObj)) {
            if (obj.target == "delete" || (obj.target[0] == "i" && obj.ctrl)) {
                closeTabIds(obj.sourceObj.map((t) => t.id));
            }
        }
    });
    onDestroy(unsubsribe);

    const onClickTabCard = (tab) => {
        chrome.tabs.update(tab.id, { active: true });
        if (tab.windowId !== currentWindowId) {
            chrome.windows.update(tab.windowId, { focused: true });
        }
    };

    const onTabTileClose = (tab) => {
        closeTabIds([tab.id]);
    };

    const onDrop = (e, dropIndex) => {
        if (searchOpenTabsText.trim() !== "" || isGroupingEnabled || duplicatesOnly) return;
        e.preventDefault();
        const rawData = e.dataTransfer.getData("text");
        if (!rawData || rawData[0] !== "t") return;
        const obj = JSON.parse(e.dataTransfer.getData("object"));
        deo.set({
            source: rawData,
            target: "t" + dropIndex.toString(),
            sourceObj: obj,
            targetObj: allTabs[dropIndex],
        });
    };

    const saveTabsAsCollection = async (tabsToSave, defaultName = "") => {
        if (!tabsToSave || tabsToSave.length === 0) return;
        const c = await open(SaveSessionModal, { defaultName });
        if (!c) return;
        setlastNewTabOperationTimeNow();
        for (const tab of tabsToSave) {
            const tabCopy = { ...tab };
            saveTabHook(tabCopy);
            await chrome.bookmarks.create({
                parentId: c.id,
                url: tabCopy.url,
                title: tabCopy.title + ":::::" + (tabCopy.favIconUrl || ""),
            });
        }
        collectionsReloadTrigger.update((n) => n + 1);
    };

    const saveFilteredToCollection = () => saveTabsAsCollection(filteredTabs);
    const saveGroup = (group) => saveTabsAsCollection(group.tabs, group.label);
    const closeGroup = (group) => closeTabIds(group.tabs.map((t) => t.id));

    const closeExtraDuplicates = async () => {
        const extras = duplicateStats.extraIds;
        if (extras.length === 0) return;
        if (extras.length === 1) {
            await closeTabIds(extras);
            return;
        }
        const confirmed = await open(CloseTabsModal, {
            count: extras.length,
            duplicatesOnly: true,
        });
        if (confirmed) {
            await closeTabIds(extras);
        }
    };

    const closeFilteredTabs = async () => {
        const tabsToClose = filteredTabs;
        if (tabsToClose.length === 0) return;
        if (tabsToClose.length === 1) {
            await closeTabIds([tabsToClose[0].id]);
            return;
        }
        const confirmed = await open(CloseTabsModal, {
            count: tabsToClose.length,
            searchQuery: searchOpenTabsText.trim(),
        });
        if (confirmed) {
            await closeTabIds(tabsToClose.map((t) => t.id));
        }
    };

    const selectWindow = (windowId) => {
        persistedSelectedWindowId = windowId;
        selectedWindowId = windowId;
        loadWindowsAndTabs();
    };

    const switchWindow = (windowId) => {
        chrome.windows.update(windowId, { focused: true });
    };

    const getActiveTab = (win) => {
        if (!win.tabs) return null;
        return win.tabs.find((t) => t.active);
    };

    const getWindowName = (win, index) => {
        const activeTab = getActiveTab(win);
        if (activeTab && activeTab.title) {
            return activeTab.title;
        }
        return `Window ${index + 1}`;
    };

    const duplicateStats = $derived.by(() => getDuplicateTabStats(allTabs));

    $effect(() => {
        if (duplicatesOnly && duplicateStats.extraCount === 0) {
            duplicatesOnly = false;
            persistedDuplicatesOnly = false;
        }
    });

    const toggleDuplicatesOnly = () => {
        duplicatesOnly = !duplicatesOnly;
        persistedDuplicatesOnly = duplicatesOnly;
    };

    const filteredTabs = $derived.by(() => {
        const query = searchOpenTabsText.trim().toLowerCase();
        let list = allTabs;
        if (duplicatesOnly) {
            list = list.filter((tab) => duplicateStats.duplicateIds.has(tab.id));
            if (!isGroupingEnabled) {
                list = [...list].sort((a, b) =>
                    (a.url || a.pendingUrl || "").localeCompare(b.url || b.pendingUrl || "")
                );
            }
        }
        if (!query) return list;
        return list.filter((tab) => {
            return (
                (tab.title && tab.title.toLowerCase().includes(query)) ||
                (tab.url && tab.url.toLowerCase().includes(query))
            );
        });
    });

    const maxPathDepth = $derived.by(() => getMaxPathDepth(allTabs));

    const groupedTabs = $derived.by(() => {
        if (groupDepth === null) return [];
        return groupTabsByDepth(filteredTabs, groupDepth);
    });

    const allGroupsCollapsed = $derived.by(() => {
        if (groupedTabs.length === 0) return false;
        return groupedTabs.every((g) => collapsedGroups.has(g.key));
    });

    const resetCollapsedGroups = () => {
        collapsedGroups = new Set();
        persistedCollapsedGroups = new Set();
    };

    const enableGrouping = () => {
        groupDepth = 0;
        persistedGroupDepth = 0;
        resetCollapsedGroups();
    };

    const disableGrouping = () => {
        groupDepth = null;
        persistedGroupDepth = null;
        resetCollapsedGroups();
    };

    const stepGroupDepth = (delta) => {
        if (groupDepth === null) return;
        const maxBound = Math.max(groupDepth, maxPathDepth);
        const next = Math.max(0, Math.min(maxBound, groupDepth + delta));
        if (next === groupDepth) return;
        groupDepth = next;
        persistedGroupDepth = next;
        resetCollapsedGroups();
    };

    const toggleGroupCollapse = (key) => {
        const next = new Set(collapsedGroups);
        if (next.has(key)) {
            next.delete(key);
        } else {
            next.add(key);
        }
        collapsedGroups = next;
        persistedCollapsedGroups = next;
    };

    const toggleAllGroupsCollapse = () => {
        const next = allGroupsCollapsed
            ? new Set()
            : new Set(groupedTabs.map((g) => g.key));
        collapsedGroups = next;
        persistedCollapsedGroups = next;
    };

    const handleGroupDragStart = (e, group) => {
        draggingGroupKey = group.key;
        dragActive.set(true);
        dragType.set("tabGroup");
        e.dataTransfer.setData("text", "g" + group.key);
        e.dataTransfer.setData("object", JSON.stringify(group.tabs));
    };

    const handleGroupDragEnd = () => {
        draggingGroupKey = null;
        dragActive.set(false);
        dragType.set("");
    };

    const getTabGroup = (tab) => {
        if (tab.groupId === -1 || !tabGroups) return null;
        return tabGroups.find((g) => g.id === tab.groupId);
    };

    const GROUP_COLORS = {
        grey: "#9aa0a6",
        blue: "#8ab4f8",
        red: "#f28b82",
        yellow: "#fdd663",
        green: "#81c995",
        pink: "#ff8bcb",
        purple: "#d7aefb",
        cyan: "#78d9ec",
        orange: "#fcad70",
    };

    const getGroupColor = (colorName) => {
        return GROUP_COLORS[colorName] || "#9aa0a6";
    };
</script>

<style>
    .sidebar-header {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 6px;
        padding-bottom: 4px;
        flex-shrink: 0;
    }
    .title-area {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
    }
    .title {
        font-size: 1.05rem;
        font-weight: 600;
        margin: 0;
        color: var(--txt);
    }
    .badge {
        background-color: var(--outline-btn-hover);
        color: var(--txt);
        font-size: 0.75rem;
        font-weight: 600;
        padding: 2px 8px;
        border-radius: 12px;
        border: 1px solid var(--outline-btn-border);
    }
    .dupes-badge {
        background-color: rgba(245, 158, 11, 0.14);
        color: var(--txt);
        font-size: 0.72rem;
        font-weight: 600;
        padding: 2px 8px;
        border-radius: 12px;
        border: 1px solid rgba(245, 158, 11, 0.45);
        transition: all 0.2s ease;
    }
    .dupes-badge:hover {
        background-color: rgba(245, 158, 11, 0.24);
        border-color: rgba(245, 158, 11, 0.65);
    }
    .dupes-badge.active {
        background-color: #d97706;
        color: #ffffff;
        border-color: #d97706;
    }
    .sidebar-container {
        display: flex;
        flex-direction: column;
        height: 100%;
        position: relative;
    }
    .scroll-container {
        flex: 1 1 0;
        min-height: 0;
        height: auto;
        overflow-y: auto;
        padding-right: 4px;
    }
    .drag-hint {
        position: absolute;
        bottom: 16px;
        left: 8px;
        right: 8px;
        font-size: 0.8rem;
        color: var(--txt);
        background: var(--bg);
        border: 1px dashed var(--outline-btn-border);
        padding: 8px 12px;
        border-radius: 8px;
        text-align: center;
        line-height: 1.3;
        box-shadow: 0 4px 12px var(--box-shadow);
        z-index: 1000;
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
    }

    /* Window Selector Styling */
    .window-section {
        margin-top: 2px;
        margin-bottom: 10px;
        padding-bottom: 10px;
        border-bottom: 1px solid var(--collection-separator);
        flex-shrink: 0;
    }
    .window-section-header {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 10px;
    }
    .window-section-title {
        font-size: 0.9rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--icon-color);
    }
    .window-list-scroll {
        display: flex;
        gap: 8px;
        overflow-x: auto;
        padding-bottom: 6px;
        scrollbar-width: thin;
        scrollbar-color: var(--outline-btn-border) transparent;
    }
    .window-list-scroll::-webkit-scrollbar {
        height: 4px;
    }
    .window-list-scroll::-webkit-scrollbar-track {
        background: transparent;
    }
    .window-list-scroll::-webkit-scrollbar-thumb {
        background-color: var(--outline-btn-border);
        border-radius: 2px;
    }
    .window-card {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 12px;
        border-radius: 8px;
        border: 1px solid var(--outline-btn-border);
        background: var(--tile-bg);
        cursor: pointer;
        transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
        min-width: 140px;
        max-width: 200px;
        outline: none;
    }
    .window-card:hover {
        background: var(--card-hover-bg);
        border-color: var(--icon-color);
    }
    .window-card.active {
        border-color: var(--accent);
        background: var(--accent-glow, rgba(15, 23, 42, 0.05));
        box-shadow: 0 0 0 1px var(--accent);
    }
    .window-favicon {
        width: 16px;
        height: 16px;
        border-radius: 3px;
        flex-shrink: 0;
        filter: drop-shadow(0 1px 1px rgba(0, 0, 0, 0.1));
    }
    .window-icon {
        color: var(--icon-color);
        flex-shrink: 0;
    }
    .window-card-info {
        display: flex;
        flex-direction: column;
        flex-grow: 1;
        min-width: 0;
        text-align: left;
    }
    .window-card-title {
        font-size: 0.8rem;
        font-weight: 600;
        color: var(--txt);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        width: 100%;
    }
    .window-card-meta {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-top: 2px;
        flex-wrap: wrap;
    }
    .window-card-tabs-count {
        font-size: 0.7rem;
        color: var(--icon-color);
    }
    .current-tag {
        font-size: 0.6rem;
        background: var(--accent);
        color: var(--accent-txt);
        padding: 0px 4px;
        border-radius: 4px;
        font-weight: 500;
        line-height: 1.2;
    }
    .window-switch-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        border: 1px solid var(--outline-btn-border);
        color: var(--icon-color);
        background: transparent;
        transition: all 0.2s ease;
        padding: 0;
        cursor: pointer;
        flex-shrink: 0;
    }
    .window-switch-btn:hover {
        background: var(--accent);
        color: var(--accent-txt);
        border-color: var(--accent);
    }

    /* Search section controls */
    .search-section {
        margin-bottom: 6px;
        flex-shrink: 0;
    }
    .sidebar-search-container {
        position: relative;
        display: flex;
        align-items: center;
        background: var(--tile-bg);
        border: 1px solid var(--outline-btn-border);
        border-radius: 8px;
        padding: 6px 10px;
        transition: all 0.2s ease;
    }
    .sidebar-search-container:focus-within {
        border-color: var(--accent);
        box-shadow: 0 0 0 2px var(--accent-glow);
    }
    .search-icon {
        color: var(--icon-color);
        margin-right: 8px;
        flex-shrink: 0;
    }
    .sidebar-search-input {
        width: 100%;
        background: transparent;
        border: none;
        outline: none;
        font-size: 0.85rem;
        color: var(--txt);
        padding: 0;
    }
    .sidebar-search-input::placeholder {
        color: var(--icon-color);
        opacity: 0.6;
    }
    .search-clear-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--icon-color);
        background: transparent;
        border: none;
        padding: 0;
        cursor: pointer;
    }
    .search-clear-btn:hover {
        color: var(--txt);
    }

    /* Sleek Group & Close All Controls Bar */
    .controls-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        margin-bottom: 8px;
        padding-bottom: 8px;
        border-bottom: 1px solid var(--collection-separator);
        flex-shrink: 0;
        flex-wrap: wrap;
    }
    .group-controls {
        display: flex;
        align-items: center;
        gap: 4px;
        min-width: 0;
    }
    .group-trigger-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 4px 10px;
        border-radius: 20px;
        border: 1px solid var(--outline-btn-border);
        background: var(--tile-bg);
        color: var(--txt);
        font-size: 0.78rem;
        font-weight: 500;
        transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
    }
    .group-trigger-pill:hover {
        background: var(--outline-btn-hover);
        border-color: var(--icon-color);
        transform: translateY(-1px);
    }
    .group-stepper-pill {
        display: inline-flex;
        align-items: center;
        border-radius: 20px;
        border: 1px solid var(--outline-btn-border);
        background: var(--tile-bg);
        overflow: hidden;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
    }
    .stepper-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 22px;
        height: 24px;
        color: var(--icon-color);
        background: transparent;
        font-size: 0.82rem;
        font-weight: 600;
        transition: background-color 0.15s ease, color 0.15s ease;
    }
    .stepper-btn:hover:not(:disabled) {
        background: var(--outline-btn-hover);
        color: var(--txt);
    }
    .stepper-btn:disabled {
        opacity: 0.3;
        cursor: not-allowed;
    }
    .stepper-btn.close-step {
        border-left: 1px solid var(--collection-separator);
    }
    .stepper-label {
        width: 66px;
        padding: 0 4px;
        box-sizing: border-box;
        text-align: center;
        font-variant-numeric: tabular-nums;
        font-size: 0.76rem;
        font-weight: 600;
        color: var(--txt);
        white-space: nowrap;
        border-left: 1px solid var(--collection-separator);
        border-right: 1px solid var(--collection-separator);
        line-height: 24px;
        user-select: none;
    }

    .collapse-all-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        border-radius: 50%;
        border: 1px solid var(--outline-btn-border);
        background: var(--tile-bg);
        color: var(--icon-color);
        flex-shrink: 0;
        transition: all 0.2s ease;
    }
    .collapse-all-btn:hover {
        color: var(--txt);
        border-color: var(--icon-color);
        background: var(--outline-btn-hover);
    }

    .close-all-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 4px 10px;
        border-radius: 20px;
        font-size: 0.78rem;
        font-weight: 600;
        border: 1px solid rgba(220, 38, 38, 0.3);
        color: var(--danger);
        background: var(--tile-bg);
        flex-shrink: 0;
        transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
    }
    .close-all-btn:hover:not(:disabled) {
        background: var(--danger);
        border-color: var(--danger);
        color: #ffffff;
        transform: translateY(-1px);
    }
    .close-all-btn:disabled {
        opacity: 0.4;
        cursor: not-allowed;
    }
    .save-collection-btn {
        padding: 4px 10px;
        font-size: 0.76rem;
        margin-left: auto;
    }
    .save-collection-btn:disabled {
        opacity: 0.4;
        cursor: not-allowed;
        transform: none;
    }
    .dupes-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 5px 8px;
        margin-bottom: 8px;
        border-radius: 8px;
        background: var(--tile-bg);
        border: 1px solid rgba(217, 119, 6, 0.3);
        font-size: 0.75rem;
        color: var(--txt);
        flex-shrink: 0;
    }
    .dedupe-btn {
        padding: 2px 8px;
        border-radius: 12px;
        font-size: 0.72rem;
        font-weight: 600;
        color: var(--txt);
        border: 1px solid rgba(245, 158, 11, 0.45);
        background: rgba(245, 158, 11, 0.14);
        flex-shrink: 0;
        transition: all 0.15s ease;
    }
    .dedupe-btn:hover {
        background: #d97706;
        border-color: #d97706;
        color: #ffffff;
    }

    /* Sleek White Group Cards */
    .tab-group {
        margin: 0 2px 10px 2px;
        border: 1px solid var(--outline-btn-border);
        border-radius: 10px;
        background: var(--tile-bg);
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.03);
        overflow: hidden;
        transition: opacity 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
    }
    .tab-group:hover {
        border-color: var(--icon-color);
        box-shadow: 0 4px 10px var(--box-shadow);
    }
    .tab-group.dragging {
        opacity: 0.4;
        border-style: dashed;
    }
    .group-header {
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 7px 6px 7px 10px;
        background: transparent;
        cursor: grab;
        user-select: none;
        transition: background-color 0.15s ease;
    }
    .group-header.expanded {
        border-bottom: 1px solid var(--collection-separator);
    }
    .group-header:active {
        cursor: grabbing;
    }
    .group-header:hover {
        background: var(--card-hover-bg);
    }
    .group-toggle {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: 1;
        min-width: 0;
        text-align: left;
        color: var(--txt);
        padding: 0;
    }
    .group-chevron {
        color: var(--icon-color);
        flex-shrink: 0;
        transform: rotate(0deg);
    }
    .group-chevron.collapsed {
        transform: rotate(-90deg);
    }
    @media (prefers-reduced-motion: no-preference) {
        .group-chevron {
            transition: transform 0.2s ease;
        }
    }
    .group-favicon {
        width: 14px;
        height: 14px;
        border-radius: 3px;
        flex-shrink: 0;
    }
    .group-label {
        font-size: 0.8rem;
        font-weight: 600;
        color: var(--txt);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        flex: 1;
        min-width: 0;
    }
    .group-count {
        font-size: 0.68rem;
        font-weight: 600;
        color: var(--icon-color);
        background: var(--outline-btn-hover);
        border: 1px solid var(--outline-btn-border);
        border-radius: 10px;
        padding: 0 6px;
        line-height: 1.45;
        flex-shrink: 0;
    }
    .group-actions {
        display: flex;
        align-items: center;
        gap: 2px;
        flex-shrink: 0;
    }
    .group-action-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 22px;
        height: 22px;
        border-radius: 6px;
        color: var(--icon-color);
        background: transparent;
        transition: all 0.15s ease;
    }
    .group-action-btn:hover {
        color: var(--txt);
        background: var(--outline-btn-hover);
    }
    .group-action-btn.danger:hover {
        background: var(--danger);
        color: #ffffff;
    }
    .group-items {
        position: relative;
        padding: 4px 6px 5px 16px;
        background: transparent;
    }
    .group-items::before {
        content: "";
        position: absolute;
        left: 9px;
        top: 6px;
        bottom: 8px;
        width: 1.5px;
        border-radius: 2px;
        background: var(--outline-btn-border);
    }

    .empty-tabs-state {
        text-align: center;
        color: var(--icon-color);
        font-size: 0.82rem;
        padding: 24px 12px;
    }
</style>

<div class="sidebar-container">
    {#if windows.length > 1}
        <div class="window-section">
            <div class="window-section-header">
                <span class="window-section-title">Open Windows</span>
                <span class="badge">{windows.length}</span>
            </div>
            <div class="window-list-scroll">
                {#each windows as win, index (win.id)}
                    <!-- svelte-ignore a11y_click_events_have_key_events -->
                    <!-- svelte-ignore a11y_no_static_element_interactions -->
                    <div
                        class="window-card"
                        class:active={selectedWindowId === win.id}
                        class:current={currentWindowId === win.id}
                        onclick={() => selectWindow(win.id)}
                        role="button"
                        tabindex="0"
                    >
                        {#if getActiveTab(win)?.favIconUrl}
                            <img
                                src={getActiveTab(win).favIconUrl}
                                alt=""
                                class="window-favicon"
                            />
                        {:else}
                            <svg class="window-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                                <line x1="3" y1="9" x2="21" y2="9"></line>
                                <line x1="9" y1="21" x2="9" y2="9"></line>
                            </svg>
                        {/if}

                        <div class="window-card-info">
                            <div class="window-card-title" title={getWindowName(win, index)}>
                                {getWindowName(win, index)}
                            </div>
                            <div class="window-card-meta">
                                <span class="window-card-tabs-count">{win.tabs ? win.tabs.length : 0} tabs</span>
                                {#if currentWindowId === win.id}
                                    <span class="current-tag">Current</span>
                                {/if}
                            </div>
                        </div>
                        <button
                            class="window-switch-btn pointer"
                            title="Switch to this window"
                            aria-label="Switch to this window"
                            onclick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                switchWindow(win.id);
                            }}>
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                                <path d="M15 3h6v6"></path>
                                <path d="M10 14 21 3"></path>
                                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                            </svg>
                        </button>
                    </div>
                {/each}
            </div>
        </div>
    {/if}

    <div class="sidebar-header">
        <div class="title-area">
            <h2 class="title">Open Tabs</h2>
            <span class="badge">{filteredTabs.length}</span>
            {#if duplicateStats.extraCount > 0}
                <button
                    type="button"
                    class="dupes-badge pointer"
                    class:active={duplicatesOnly}
                    onclick={toggleDuplicatesOnly}
                    title={duplicatesOnly ? "Show all tabs" : "Filter to duplicate tabs"}
                >
                    {duplicateStats.extraCount} {duplicateStats.extraCount === 1 ? "dupe" : "dupes"}
                </button>
            {/if}
        </div>
        {#if allTabs.length > 0}
            <button
                class="rounded-button save-collection-btn pointer"
                disabled={filteredTabs.length === 0}
                onclick={saveFilteredToCollection}
                title={searchOpenTabsText.trim() || duplicatesOnly
                    ? `Save ${filteredTabs.length} filtered tab${filteredTabs.length === 1 ? "" : "s"} to collection`
                    : `Save all ${filteredTabs.length} open tab${filteredTabs.length === 1 ? "" : "s"} to collection`}
            >
                Save to Collection
            </button>
        {/if}
    </div>

    <!-- Search Input -->
    <div class="search-section">
        <div class="sidebar-search-container">
            <svg class="search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="11" cy="11" r="8"></circle>
                <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
            <input
                type="text"
                placeholder="Search open tabs..."
                bind:value={searchOpenTabsText}
                class="sidebar-search-input"
            />
            {#if searchOpenTabsText}
                <button
                    class="search-clear-btn pointer"
                    onclick={() => (searchOpenTabsText = "")}
                    title="Clear search"
                    aria-label="Clear search"
                >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <line x1="18" y1="6" x2="6" y2="18"></line>
                        <line x1="6" y1="6" x2="18" y2="18"></line>
                    </svg>
                </button>
            {/if}
        </div>
    </div>

    <!-- Grouping & Close All Controls -->
    {#if allTabs.length > 0}
        <div class="controls-bar">
            <div class="group-controls">
                {#if !isGroupingEnabled}
                    <button
                        type="button"
                        class="group-trigger-pill pointer"
                        onclick={enableGrouping}
                        title="Group tabs by URL host or subpath"
                    >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                            <rect x="3" y="3" width="7" height="7" rx="1"></rect>
                            <rect x="14" y="3" width="7" height="7" rx="1"></rect>
                            <rect x="3" y="14" width="7" height="7" rx="1"></rect>
                            <rect x="14" y="14" width="7" height="7" rx="1"></rect>
                        </svg>
                        <span>Group</span>
                    </button>
                {:else}
                    <div class="group-stepper-pill" role="group" aria-label="URL grouping depth">
                        <button
                            type="button"
                            class="stepper-btn pointer"
                            disabled={groupDepth <= 0}
                            onclick={() => stepGroupDepth(-1)}
                            title="Fewer subpath levels"
                            aria-label="Decrease subpath depth"
                        >
                            −
                        </button>
                        <span
                            class="stepper-label"
                            title={groupDepth === 0
                                ? "Grouping by host"
                                : `Grouping by host + first ${groupDepth} path segment${groupDepth === 1 ? "" : "s"}`}
                        >
                            {formatGroupDepthLabel(groupDepth)}
                        </span>
                        <button
                            type="button"
                            class="stepper-btn pointer"
                            disabled={groupDepth >= maxPathDepth}
                            onclick={() => stepGroupDepth(1)}
                            title={groupDepth >= maxPathDepth
                                ? "At deepest URL path"
                                : "Include next / subpath level"}
                            aria-label="Increase subpath depth"
                        >
                            +
                        </button>
                        <button
                            type="button"
                            class="stepper-btn close-step pointer"
                            onclick={disableGrouping}
                            title="Turn off grouping"
                            aria-label="Turn off grouping"
                        >
                            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                            </svg>
                        </button>
                    </div>

                    {#if groupedTabs.length > 0}
                        <button
                            type="button"
                            class="collapse-all-btn pointer"
                            aria-expanded={!allGroupsCollapsed}
                            title={allGroupsCollapsed ? "Expand all groups" : "Collapse all groups"}
                            aria-label={allGroupsCollapsed ? "Expand all groups" : "Collapse all groups"}
                            onclick={toggleAllGroupsCollapse}
                        >
                            {#if allGroupsCollapsed}
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                    <polyline points="7 13 12 18 17 13"></polyline>
                                    <polyline points="7 6 12 11 17 6"></polyline>
                                </svg>
                            {:else}
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                    <polyline points="17 11 12 6 7 11"></polyline>
                                    <polyline points="17 18 12 13 7 18"></polyline>
                                </svg>
                            {/if}
                        </button>
                    {/if}
                {/if}
            </div>

            <button
                type="button"
                class="close-all-btn pointer"
                disabled={filteredTabs.length === 0}
                onclick={closeFilteredTabs}
                title={searchOpenTabsText.trim() || duplicatesOnly
                    ? `Close ${filteredTabs.length} filtered tab${filteredTabs.length === 1 ? "" : "s"}`
                    : `Close all ${filteredTabs.length} open tab${filteredTabs.length === 1 ? "" : "s"}`}
            >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18"></line>
                    <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
                <span>{searchOpenTabsText.trim() || duplicatesOnly ? `Close ${filteredTabs.length}` : "Close All"}</span>
            </button>
        </div>

        {#if duplicatesOnly && duplicateStats.extraCount > 0}
            <div class="dupes-banner">
                <span>Showing {duplicateStats.duplicateIds.size} duplicate tabs</span>
                <button
                    type="button"
                    class="dedupe-btn pointer"
                    onclick={closeExtraDuplicates}
                    title="Close extra duplicate tabs while keeping one per URL"
                >
                    Close {duplicateStats.extraCount} {duplicateStats.extraCount === 1 ? "extra" : "extras"}
                </button>
            </div>
        {/if}
    {/if}

    <div class="scroll scroll-container">
        {#if filteredTabs.length === 0}
            <div class="empty-tabs-state">
                {searchOpenTabsText.trim() ? "No matching tabs found." : "No open tabs in this window."}
            </div>
        {:else if !isGroupingEnabled}
            {#each filteredTabs as tab, i (tab.id)}
                {@const prevTab = i > 0 ? filteredTabs[i - 1] : null}
                {@const nextTab = i < filteredTabs.length - 1 ? filteredTabs[i + 1] : null}
                {@const isGrouped = tab.groupId !== -1}
                {@const sameAsPrev = isGrouped && prevTab && prevTab.groupId === tab.groupId}
                {@const sameAsNext = isGrouped && nextTab && nextTab.groupId === tab.groupId}
                {@const groupPos = !isGrouped ? null : (!sameAsPrev && !sameAsNext ? "single" : (!sameAsPrev && sameAsNext ? "start" : (sameAsPrev && sameAsNext ? "middle" : "end")))}
                <TabTile
                    {tab}
                    index={i}
                    groupTitle={getTabGroup(tab) ? getTabGroup(tab).title : ""}
                    groupColor={getTabGroup(tab) ? getGroupColor(getTabGroup(tab).color) : ""}
                    {groupPos}
                    draggable={true}
                    allowReorderDrop={!searchOpenTabsText.trim() && !duplicatesOnly}
                    {onClickTabCard}
                    {onTabTileClose}
                    {onDrop} />
            {/each}
            {#if !searchOpenTabsText.trim() && !duplicatesOnly}
                <EmptyTabTile index={allTabs.length} {onDrop} />
            {/if}
        {:else}
            {#each groupedTabs as group (group.key)}
                {@const isCollapsed = collapsedGroups.has(group.key)}
                <section class="tab-group" class:dragging={draggingGroupKey === group.key} aria-label={group.label}>
                    <!-- svelte-ignore a11y_no_static_element_interactions -->
                    <div
                        class="group-header"
                        class:expanded={!isCollapsed}
                        draggable="true"
                        ondragstart={(e) => handleGroupDragStart(e, group)}
                        ondragend={handleGroupDragEnd}
                    >
                        <button
                            type="button"
                            class="group-toggle pointer"
                            aria-expanded={!isCollapsed}
                            onclick={() => toggleGroupCollapse(group.key)}
                        >
                            <svg
                                class="group-chevron"
                                class:collapsed={isCollapsed}
                                width="12"
                                height="12"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="2.5"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                            >
                                <polyline points="6 9 12 15 18 9"></polyline>
                            </svg>
                            {#if group.favicon}
                                <img
                                    src={group.favicon}
                                    alt=""
                                    class="group-favicon"
                                    onerror={(e) => {
                                        e.currentTarget.style.display = "none";
                                    }}
                                />
                            {/if}
                            <span class="group-label" title={group.label}>{group.label}</span>
                            <span class="group-count">{group.tabs.length}</span>
                        </button>

                        <div class="group-actions">
                            <button
                                type="button"
                                class="group-action-btn pointer"
                                title="Save group to collection"
                                aria-label="Save group to collection"
                                onclick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    saveGroup(group);
                                }}
                            >
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                    <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path>
                                </svg>
                            </button>
                            <button
                                type="button"
                                class="group-action-btn danger pointer"
                                title="Close all tabs in group"
                                aria-label="Close all tabs in group"
                                onclick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    closeGroup(group);
                                }}
                            >
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                                    <line x1="18" y1="6" x2="6" y2="18"></line>
                                    <line x1="6" y1="6" x2="18" y2="18"></line>
                                </svg>
                            </button>
                        </div>
                    </div>

                    {#if !isCollapsed}
                        <div class="group-items">
                            {#each group.tabs as tab, i (tab.id)}
                                <TabTile
                                    {tab}
                                    index={i}
                                    groupTitle={getTabGroup(tab) ? getTabGroup(tab).title : ""}
                                    groupColor={getTabGroup(tab) ? getGroupColor(getTabGroup(tab).color) : ""}
                                    groupPos={null}
                                    draggable={true}
                                    allowReorderDrop={false}
                                    inGroup={true}
                                    {onClickTabCard}
                                    {onTabTileClose}
                                    {onDrop} />
                            {/each}
                        </div>
                    {/if}
                </section>
            {/each}
        {/if}
    </div>

    {#if $dragActive && ($dragType === "tab" || $dragType === "tabGroup")}
        <div class="drag-hint" transition:fade>
            💡 Hold <strong>Ctrl</strong> or <strong>Alt</strong> while dropping to close the {$dragType === "tabGroup" ? "group" : "tab"}.
        </div>
    {/if}
</div>
