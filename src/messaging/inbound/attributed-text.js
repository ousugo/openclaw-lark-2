"use strict";
// SPDX-License-Identifier: MIT
const { escapeRegExp, safeParse } = require('../converters/utils.js');

// Match original transport keys once. A label is display data, never a new
// placeholder or a fragment of command syntax. A space keeps word boundaries.
function projectText(text, mentions, botOpenId, dropUnknown = false) {
    const byKey = new Map((mentions ?? []).filter(m => typeof m?.key === 'string' && m.key).map(m => [m.key, m]));
    if (!byKey.size && !dropUnknown) return { content: text, commandText: text.trim(), commandSource: { text, ranges: [] } };
    const keys = [...byKey.keys()].filter(key => !/^@_user_\d+$/u.test(key)).sort((a, b) => b.length - a.length).map(escapeRegExp);
    keys.push('@_user_\\d+');
    const ranges = [];
    const pattern = new RegExp(keys.join('|'), 'g');
    let offset = 0, content = '';
    for (const match of text.matchAll(pattern)) {
        if (match.index < offset) continue;
        const preceding = text.slice(offset, match.index);
        content += preceding;
        const leading = offset === 0 && !preceding.trim();
        offset = match.index + match[0].length;
        const mention = byKey.get(match[0]);
        if (!mention) {
            if (!dropUnknown) content += match[0];
            continue;
        }
        if (botOpenId && mention.id?.open_id === botOpenId && leading) {
            // Only a real leading self mention may consume its addressing punctuation.
            offset += /^[\s,，:：]*/u.exec(text.slice(offset))[0].length;
            content = '';
        } else {
            const start = content.length;
            content += `@${mention.name ?? ''}`;
            ranges.push({ start, end: content.length });
        }
    }
    content += text.slice(offset);
    const commandSource = { text: content, ranges };
    return { content, commandText: projectSource(commandSource), commandSource };
}
function projectTextMessage(message, botOpenId, dropUnknown = false) {
    const text = safeParse(message.content)?.text;
    if (typeof text !== 'string') return { content: dropUnknown ? '' : message.content, commandText: '' };
    return projectText(text, message.mentions, botOpenId, dropUnknown);
}
// The SDK's optional ChannelCommandSource shape is plain data. Build it here
// without making the newer command-source helpers a required SDK dependency.
function joinSources(parts, separator = '') {
    let text = '';
    const ranges = [];
    for (const [index, part] of parts.entries()) {
        if (index) text += separator;
        const offset = text.length;
        text += part.text;
        for (const { start, end } of part.ranges) ranges.push({ start: offset + start, end: offset + end });
    }
    return { text, ranges };
}
function opaqueSource(text) {
    return { text, ranges: text ? [{ start: 0, end: text.length }] : [] };
}
function projectSource(source) {
    let offset = 0, projected = '';
    for (const { start, end } of source.ranges) {
        projected += source.text.slice(offset, start) + ' '.repeat(end - start);
        offset = end;
    }
    const text = (projected + source.text.slice(offset)).trim();
    // Preserve command argument positions; compact display-only gaps for ordinary probes.
    return text.startsWith('/') || !source.ranges.length ? text : text.replace(/[^\S\r\n]+/g, ' ').replace(/ *\n */g, '\n');
}
// Only locally merged events carry this symbol; wire fields cannot override attribution.
const preparedText = Symbol('feishu.preparedText');
module.exports = { projectText, projectTextMessage, preparedText, joinSources, opaqueSource, projectSource };
