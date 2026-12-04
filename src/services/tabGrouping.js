/**
 * Inspect open tabs to determine the deepest URL path segment count present.
 */
export function getMaxPathDepth(tabs) {
    let max = 0;
    for (const tab of tabs || []) {
        const rawUrl = tab?.url || tab?.pendingUrl || "";
        if (!rawUrl) continue;
        try {
            const parsed = new URL(rawUrl);
            if (
                parsed.protocol === "data:" ||
                parsed.protocol === "about:" ||
                parsed.protocol === "javascript:"
            ) {
                continue;
            }
            const count = parsed.pathname.split("/").filter(Boolean).length;
            if (count > max) max = count;
        } catch {
            // ignore non-parseable URLs
        }
    }
    return max;
}

/**
 * Format a concise human label for a grouping depth (0 = Host, N >= 1 = Host + N/).
 */
export function formatGroupDepthLabel(depth) {
    if (depth === null || depth === undefined || depth < 0) return "Off";
    if (depth === 0) return "Host";
    return `Host + ${depth}/`;
}

/**
 * Compute the grouping key for a browser tab based on its URL and path depth.
 * depth = 0 -> host only; depth = N -> host + first N path segments.
 */
export function getTabGroupKey(tab, depth) {
    if (depth === null || depth === undefined || depth < 0) return "";
    const rawUrl = tab?.url || tab?.pendingUrl || "";
    if (!rawUrl) return "Other";

    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === "data:") return "data:";
        if (parsed.protocol === "blob:") {
            return parsed.origin && parsed.origin !== "null"
                ? `blob:${parsed.origin}`
                : "blob:";
        }
        if (parsed.protocol === "about:" || parsed.protocol === "javascript:") {
            return rawUrl.slice(0, 60);
        }

        const isHttp = parsed.protocol === "http:" || parsed.protocol === "https:";
        const isFile = parsed.protocol === "file:";
        const base = isHttp
            ? parsed.host
            : parsed.host
                ? `${parsed.protocol}//${parsed.host}`
                : isFile
                    ? "file://"
                    : rawUrl.slice(0, 60);

        if (depth === 0) {
            return base || "Other";
        }

        const segments = parsed.pathname.split("/").filter(Boolean);
        if (segments.length === 0) {
            return base || "Other";
        }

        const subSegments = segments.slice(0, depth).join("/");
        return isFile ? `file:///${subSegments}` : `${base}/${subSegments}`;
    } catch {
        return "Other";
    }
}

/**
 * Group tabs into ordered buckets while preserving first-seen group and tab order.
 */
export function groupTabsByDepth(tabs, depth) {
    if (depth === null || depth === undefined || depth < 0) return [];
    const groupMap = new Map();

    for (const tab of tabs) {
        const key = getTabGroupKey(tab, depth);
        let group = groupMap.get(key);
        if (!group) {
            group = {
                key,
                label: key,
                favicon: tab.favIconUrl || "",
                tabs: [],
            };
            groupMap.set(key, group);
        } else if (!group.favicon && tab.favIconUrl) {
            group.favicon = tab.favIconUrl;
        }
        group.tabs.push(tab);
    }

    return Array.from(groupMap.values());
}

/**
 * Normalize a tab URL for duplicate detection (keeps query/pathname, strips trailing bare '#').
 */
function normalizeUrlForDuplicates(tab) {
    const raw = (tab?.url || tab?.pendingUrl || "").trim();
    if (!raw) return "";
    return raw.endsWith("#") ? raw.slice(0, -1) : raw;
}

/**
 * Compute duplicate tab statistics across open tabs.
 * Keeps the active tab (or first occurrence) per URL and marks remaining tabs as extras.
 */
export function getDuplicateTabStats(tabs) {
    const byUrl = new Map();
    for (const tab of tabs || []) {
        const key = normalizeUrlForDuplicates(tab);
        if (!key) continue;
        let list = byUrl.get(key);
        if (!list) {
            list = [];
            byUrl.set(key, list);
        }
        list.push(tab);
    }

    const duplicateIds = new Set();
    const extraIds = [];

    for (const list of byUrl.values()) {
        if (list.length < 2) continue;
        const keepTab = list.find((t) => t.active) || list[0];
        for (const tab of list) {
            duplicateIds.add(tab.id);
            if (tab.id !== keepTab.id) {
                extraIds.push(tab.id);
            }
        }
    }

    return {
        duplicateIds,
        extraIds,
        extraCount: extraIds.length,
    };
}

