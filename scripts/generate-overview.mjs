#!/usr/bin/env node
/**
 * Generates modular, clickable GitHub profile assets and updates README.md:
 * - assets/status-{light,dark}.svg       (Header status indicator)
 * - assets/prs-{light,dark}.svg          (Clickable all-PR summary + dot matrix)
 * - assets/prs-{merged,open,closed}-{light,dark}.svg (Clickable per-state pills)
 * - assets/repos/<slug>-{light,dark}.svg (Fixed-width 4-column grid cards with logos)
 * - README.md                            (Header + live visitors badge + clickable <picture> links)
 *
 * Zero external dependencies. Requires Node 20+.
 */

import fs from "node:fs";
import path from "node:path";

const SUMMARY_WIDTH = 840;
const MATRIX_COLS = 25;
const MATRIX_MAX_ROWS = 6;
const MATRIX_CAPACITY = MATRIX_COLS * MATRIX_MAX_ROWS; // 150
const CHIP_WIDTH = 205;
const CHIP_HEIGHT = 64;
const PIPS_PER_ROW = 12;
const CHIP_MAX_PIPS = PIPS_PER_ROW * 2; // 24
const STATUS_SIZE = 20;

const SANS =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif";
const MONO =
  "ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, Liberation Mono, monospace";

const THEMES = {
  dark: {
    cardBg: "#0d1117",
    cardBorder: "#30363d",
    surfaceBg: "#161b22",
    surfaceBorder: "#30363d",
    chipBg: "#161b22",
    chipBorder: "#30363d",
    fg: "#f0f6fc",
    muted: "#9198a1",
    merged: "#3b82f6",
    open: "#22c55e",
    closed: "#ef4444",
    emptyStroke: "#30363d",
  },
  light: {
    cardBg: "#ffffff",
    cardBorder: "#d0d7de",
    surfaceBg: "#f6f8fa",
    surfaceBorder: "#d0d7de",
    chipBg: "#f6f8fa",
    chipBorder: "#d0d7de",
    fg: "#1f2328",
    muted: "#59636e",
    merged: "#2563eb",
    open: "#16a34a",
    closed: "#dc2626",
    emptyStroke: "#d0d7de",
  },
};

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      args[key] = next;
      i++;
    } else {
      args[key] = "true";
    }
  }
  return args;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function slugify(str) {
  return str.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
}

function estimateTextWidth(text, fontSize, isMono = false) {
  if (isMono) {
    return text.length * fontSize * 0.63;
  }
  let width = 0;
  for (const ch of text) {
    if ("ilIjft.,;:|!'` ".includes(ch)) width += fontSize * 0.34;
    else if ("mwMW@%&".includes(ch)) width += fontSize * 0.88;
    else if (ch >= "A" && ch <= "Z") width += fontSize * 0.72;
    else if (ch >= "0" && ch <= "9") width += fontSize * 0.62;
    else if (ch === "-" || ch === "_") width += fontSize * 0.48;
    else width += fontSize * 0.59;
  }
  return width;
}

async function fetchGraphQLPRs(username, token) {
  const query = `
    query($login: String!, $cursor: String) {
      user(login: $login) {
        pullRequests(first: 100, after: $cursor, orderBy: { field: CREATED_AT, direction: DESC }) {
          pageInfo {
            hasNextPage
            endCursor
          }
          nodes {
            state
            repository {
              name
              nameWithOwner
              url
              isPrivate
              owner {
                __typename
                login
                avatarUrl(size: 64)
                ... on Organization {
                  name
                }
              }
            }
          }
        }
      }
    }
  `;

  const nodes = [];
  let cursor = null;
  let hasNext = true;

  while (hasNext) {
    const res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "github-overview-generator",
      },
      body: JSON.stringify({ query, variables: { login: username, cursor } }),
    });

    if (!res.ok) {
      throw new Error(`GitHub GraphQL failed (${res.status}): ${await res.text()}`);
    }
    const json = await res.json();
    if (json.errors?.length) {
      throw new Error(`GitHub GraphQL error: ${json.errors.map((e) => e.message).join("; ")}`);
    }

    const prData = json.data?.user?.pullRequests;
    if (!prData) {
      throw new Error(`GitHub user "${username}" not found.`);
    }

    nodes.push(...(prData.nodes || []));
    hasNext = Boolean(prData.pageInfo?.hasNextPage);
    cursor = prData.pageInfo?.endCursor || null;
  }

  return nodes;
}

async function fetchRestPRs(username) {
  const states = [
    { key: "MERGED", q: `type:pr+author:${encodeURIComponent(username)}+is:merged` },
    { key: "OPEN", q: `type:pr+author:${encodeURIComponent(username)}+is:open` },
    { key: "CLOSED", q: `type:pr+author:${encodeURIComponent(username)}+is:closed+is:unmerged` },
  ];

  const nodes = [];
  for (const { key, q } of states) {
    let page = 1;
    while (page <= 10) {
      const url = `https://api.github.com/search/issues?q=${q}&per_page=100&page=${page}`;
      const res = await fetch(url, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "github-overview-generator",
        },
      });
      if (!res.ok) {
        throw new Error(`GitHub REST search failed (${res.status}): ${await res.text()}`);
      }
      const json = await res.json();
      const items = json.items || [];
      for (const item of items) {
        const repoUrl = item.repository_url || "";
        const parts = repoUrl.split("/");
        const name = parts[parts.length - 1] || "unknown";
        const owner = parts[parts.length - 2] || "unknown";
        nodes.push({
          state: key,
          repository: {
            name,
            nameWithOwner: `${owner}/${name}`,
            url: `https://github.com/${owner}/${name}`,
            isPrivate: false,
            owner: {
              login: owner,
              avatarUrl: `https://github.com/${encodeURIComponent(owner)}.png?size=64`,
            },
          },
        });
      }
      if (items.length < 100 || nodes.length >= 1000) break;
      page++;
    }
  }
  return nodes;
}

function aggregatePullRequests(nodes, username, { groupBy, excludeOwn, includePrivate, maxItems }) {
  let merged = 0;
  let open = 0;
  let closed = 0;
  const groups = new Map();

  for (const node of nodes) {
    const repo = node.repository;
    if (!repo) continue;
    if (!includePrivate && repo.isPrivate) continue;

    const ownerLogin = repo.owner?.login || "unknown";
    const isOwn = ownerLogin.toLowerCase() === username.toLowerCase();
    if (excludeOwn && isOwn) continue;

    if (node.state === "MERGED") merged++;
    else if (node.state === "OPEN") open++;
    else if (node.state === "CLOSED") closed++;

    const isRepoMode = groupBy === "repo";
    const key = isRepoMode ? repo.nameWithOwner : ownerLogin;
    const displayName = isRepoMode
      ? repo.name
      : repo.owner?.name || ownerLogin;
    const linkUrl = isRepoMode
      ? `https://github.com/${encodeURIComponent(ownerLogin)}/${encodeURIComponent(repo.name)}/pulls?q=${encodeURIComponent(`is:pr author:${username}`)}`
      : `https://github.com/search?q=${encodeURIComponent(`is:pr author:${username} user:${ownerLogin}`)}&type=pullrequests`;

    if (!groups.has(key)) {
      groups.set(key, {
        key,
        slug: slugify(key.replace("/", "--")),
        displayName,
        ownerLogin,
        avatarUrl:
          repo.owner?.avatarUrl ||
          `https://github.com/${encodeURIComponent(ownerLogin)}.png?size=64`,
        linkUrl,
        merged: 0,
        open: 0,
        closed: 0,
      });
    }

    const entry = groups.get(key);
    if (node.state === "MERGED") entry.merged++;
    else if (node.state === "OPEN") entry.open++;
    else if (node.state === "CLOSED") entry.closed++;
  }

  const sorted = [...groups.values()].sort((a, b) => {
    const totalA = a.merged + a.open + a.closed;
    const totalB = b.merged + b.open + b.closed;
    if (totalB !== totalA) return totalB - totalA;
    if (b.merged !== a.merged) return b.merged - a.merged;
    return a.displayName.localeCompare(b.displayName);
  });

  const overflowCount = Math.max(0, sorted.length - maxItems);
  const items = sorted.slice(0, maxItems);

  return { merged, open, closed, items, overflowCount };
}

async function fetchAvatarsAsDataUris(items) {
  const uniqueOwners = new Map();
  for (const item of items) {
    if (!uniqueOwners.has(item.ownerLogin)) {
      uniqueOwners.set(item.ownerLogin, item.avatarUrl);
    }
  }

  const entries = [...uniqueOwners.entries()];
  const result = new Map();
  const concurrency = 8;

  for (let i = 0; i < entries.length; i += concurrency) {
    const batch = entries.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async ([login, url]) => {
        try {
          const res = await fetch(url, {
            headers: { "User-Agent": "github-overview-generator" },
          });
          if (!res.ok) return;
          const mime = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
          const buf = Buffer.from(await res.arrayBuffer());
          result.set(login, `data:${mime};base64,${buf.toString("base64")}`);
        } catch {
          // Fall back to initial badge if network fails for an avatar.
        }
      })
    );
  }

  return result;
}

function allocateCounts(counts, capacity) {
  const total = counts.reduce((sum, n) => sum + n, 0);
  if (total === 0) return counts.map(() => 0);
  if (total <= capacity) return [...counts];

  const raw = counts.map((n) => (n / total) * capacity);
  const floored = raw.map((v, idx) => (counts[idx] > 0 ? Math.max(1, Math.floor(v)) : 0));

  let diff = capacity - floored.reduce((a, b) => a + b, 0);
  if (diff > 0) {
    const order = raw
      .map((v, idx) => ({ idx, rem: v - floored[idx] }))
      .sort((a, b) => b.rem - a.rem);
    for (let i = 0; i < diff; i++) {
      floored[order[i % order.length].idx]++;
    }
  } else if (diff < 0) {
    const order = floored
      .map((v, idx) => ({ idx, val: v }))
      .sort((a, b) => b.val - a.val);
    let i = 0;
    while (diff < 0 && i < order.length * 4) {
      const target = order[i % order.length].idx;
      if (floored[target] > 1) {
        floored[target]--;
        diff++;
      }
      i++;
    }
  }
  return floored;
}

function renderStatusSvg(themeName) {
  const t = THEMES[themeName];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${STATUS_SIZE}" height="${STATUS_SIZE}" viewBox="0 0 20 20" role="img" aria-hidden="true">
  <circle cx="10" cy="10" r="8.5" fill="${t.surfaceBg}" stroke="${t.surfaceBorder}" stroke-width="1.2"/>
  <circle cx="10" cy="10" r="4.5" fill="${t.open}"/>
</svg>
`;
}

function renderSummarySvg(data, themeName) {
  const t = THEMES[themeName];
  const total = data.merged + data.open + data.closed;

  const rows =
    total <= MATRIX_CAPACITY
      ? Math.max(2, Math.ceil(Math.max(total, MATRIX_COLS) / MATRIX_COLS))
      : MATRIX_MAX_ROWS;
  const slotCount = rows * MATRIX_COLS;
  const [mDots, oDots, cDots] = allocateCounts([data.merged, data.open, data.closed], MATRIX_CAPACITY);

  const dotSize = 10;
  const dotGap = 4;
  const matrixW = MATRIX_COLS * dotSize + (MATRIX_COLS - 1) * dotGap; // 346
  const matrixH = rows * dotSize + (rows - 1) * dotGap;
  const padY = 20;
  const contentH = Math.max(66, matrixH);
  const height = contentH + padY * 2;

  const matrixX = SUMMARY_WIDTH - matrixW - 24;
  const matrixY = (height - matrixH) / 2;

  const dotsParts = [];
  for (let i = 0; i < slotCount; i++) {
    const col = i % MATRIX_COLS;
    const row = Math.floor(i / MATRIX_COLS);
    const cx = (col * (dotSize + dotGap) + dotSize / 2).toFixed(1);
    const cy = (row * (dotSize + dotGap) + dotSize / 2).toFixed(1);
    const r = (dotSize / 2).toFixed(1);

    if (i < mDots) {
      dotsParts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${t.merged}"/>`);
    } else if (i < mDots + oDots) {
      dotsParts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${t.open}"/>`);
    } else if (i < mDots + oDots + cDots) {
      dotsParts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${t.closed}"/>`);
    } else {
      dotsParts.push(
        `<circle cx="${cx}" cy="${cy}" r="4.2" fill="none" stroke="${t.emptyStroke}" stroke-width="1.3"/>`
      );
    }
  }

  const totalStr = String(total);
  const totalW = estimateTextWidth(totalStr, 54, false);
  const textY = height / 2 + 18;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SUMMARY_WIDTH}" height="${height}" viewBox="0 0 ${SUMMARY_WIDTH} ${height}" role="img" aria-label="${total} pull requests">
  <title>${total} pull requests (click to view all)</title>
  <rect x="0.5" y="0.5" width="${SUMMARY_WIDTH - 1}" height="${height - 1}" rx="12" fill="${t.surfaceBg}" stroke="${t.surfaceBorder}" stroke-width="1"/>
  <g transform="translate(26, ${textY.toFixed(1)})">
    <text x="0" y="0" font-family="${SANS}" font-size="54" font-weight="700" letter-spacing="-1.2" fill="${t.fg}">${escapeXml(totalStr)}</text>
    <text x="${(totalW + 14).toFixed(1)}" y="0" font-family="${SANS}" font-size="18" fill="${t.muted}">pull requests</text>
  </g>
  <g transform="translate(${matrixX.toFixed(1)}, ${matrixY.toFixed(1)})">
    ${dotsParts.join("")}
  </g>
</svg>
`;
}

function renderStatePillSvg(count, label, color, themeName) {
  const t = THEMES[themeName];
  const height = 36;
  const countStr = String(count);
  const countW = estimateTextWidth(countStr, 15, false);
  const labelW = estimateTextWidth(label, 15, false);
  const width = Math.ceil(14 + 10 + 9 + countW + 5 + labelW + 16);
  const cy = height / 2;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${count} ${label} pull requests">
  <title>${count} ${label} pull requests</title>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="9" fill="${t.surfaceBg}" stroke="${t.surfaceBorder}" stroke-width="1"/>
  <circle cx="19" cy="${cy}" r="5" fill="${color}"/>
  <text x="32" y="23.5" font-family="${SANS}" font-size="15" font-weight="600" fill="${t.fg}">${escapeXml(countStr)} <tspan font-weight="400" fill="${t.muted}">${escapeXml(label)}</tspan></text>
</svg>
`;
}

function truncateToWidth(text, fontSize, maxWidth) {
  if (estimateTextWidth(text, fontSize, false) <= maxWidth) return text;
  let end = text.length;
  while (end > 1 && estimateTextWidth(`${text.slice(0, end)}…`, fontSize, false) > maxWidth) {
    end--;
  }
  return `${text.slice(0, end)}…`;
}

function renderChipSvg(item, avatarDataUri, themeName, maxPips) {
  const t = THEMES[themeName];
  const total = item.merged + item.open + item.closed;
  const effectiveMax = Math.min(maxPips, CHIP_MAX_PIPS);

  let pips = { m: item.merged, o: item.open, c: item.closed, extraText: "" };
  if (total > effectiveMax) {
    const cap = Math.max(1, effectiveMax - 3);
    const [m, o, c] = allocateCounts([item.merged, item.open, item.closed], cap);
    pips = { m, o, c, extraText: `+${total - cap}` };
  }

  const logoSize = 36;
  const logoX = 10;
  const logoY = (CHIP_HEIGHT - logoSize) / 2; // 14
  const contentX = logoX + logoSize + 10; // 56
  const maxTextW = CHIP_WIDTH - contentX - 10; // 139
  const fontSize = 13.5;
  const displayTitle = truncateToWidth(item.displayName, fontSize, maxTextW);

  const pipSize = 8;
  const pipGap = 3;
  const pipPitch = pipSize + pipGap; // 11
  const pipsRow1Y = 35;
  const pipsRow2Y = 46;

  const pipColors = [];
  for (let i = 0; i < pips.m; i++) pipColors.push(t.merged);
  for (let i = 0; i < pips.o; i++) pipColors.push(t.open);
  for (let i = 0; i < pips.c; i++) pipColors.push(t.closed);

  const pipSvg = [];
  let lastX = contentX;
  let lastY = pipsRow1Y;
  for (let i = 0; i < pipColors.length; i++) {
    const col = i % PIPS_PER_ROW;
    const row = Math.floor(i / PIPS_PER_ROW);
    const px = contentX + col * pipPitch;
    const py = row === 0 ? pipsRow1Y : pipsRow2Y;
    pipSvg.push(
      `<rect x="${px}" y="${py}" width="${pipSize}" height="${pipSize}" rx="2.2" fill="${pipColors[i]}"/>`
    );
    lastX = px + pipSize;
    lastY = py;
  }

  const extraSvg = pips.extraText
    ? `<text x="${lastX + 4}" y="${lastY + 7.5}" font-family="${MONO}" font-size="11" font-weight="600" fill="${t.muted}">${escapeXml(pips.extraText)}</text>`
    : "";

  const initial = item.displayName.replace(/[^a-zA-Z0-9]/g, "").slice(0, 1).toUpperCase() || "R";
  const logoSvg = avatarDataUri
    ? `<defs><clipPath id="logoClip"><rect x="${logoX}" y="${logoY}" width="${logoSize}" height="${logoSize}" rx="7"/></clipPath></defs>
  <image href="${avatarDataUri}" x="${logoX}" y="${logoY}" width="${logoSize}" height="${logoSize}" clip-path="url(#logoClip)" preserveAspectRatio="xMidYMid slice"/>
  <rect x="${logoX}" y="${logoY}" width="${logoSize}" height="${logoSize}" rx="7" fill="none" stroke="${t.chipBorder}" stroke-width="0.8"/>`
    : `<rect x="${logoX}" y="${logoY}" width="${logoSize}" height="${logoSize}" rx="7" fill="${t.cardBg}" stroke="${t.chipBorder}" stroke-width="0.8"/>
  <text x="${logoX + logoSize / 2}" y="${logoY + 23}" text-anchor="middle" font-family="${MONO}" font-size="15" font-weight="600" fill="${t.muted}">${escapeXml(initial)}</text>`;

  const alt = `${item.displayName}: ${item.merged} merged, ${item.open} open, ${item.closed} closed`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CHIP_WIDTH}" height="${CHIP_HEIGHT}" viewBox="0 0 ${CHIP_WIDTH} ${CHIP_HEIGHT}" role="img" aria-label="${escapeXml(alt)}">
  <title>${escapeXml(alt)}</title>
  <rect x="0.5" y="0.5" width="${CHIP_WIDTH - 1}" height="${CHIP_HEIGHT - 1}" rx="9" fill="${t.chipBg}" stroke="${t.chipBorder}" stroke-width="1"/>
  ${logoSvg}
  <text x="${contentX}" y="26" font-family="${SANS}" font-size="${fontSize}" font-weight="600" fill="${t.fg}">${escapeXml(displayTitle)}</text>
  ${pipSvg.join("")}
  ${extraSvg}
</svg>
`;
}

function buildReadmeBlock(username, data, { excludeOwn }) {
  const total = data.merged + data.open + data.closed;
  const baseQuery = excludeOwn
    ? `is:pr author:${username} -user:${username}`
    : `is:pr author:${username}`;
  const prSearchUrl = (extra = "") =>
    `https://github.com/search?q=${encodeURIComponent(extra ? `${baseQuery} ${extra}` : baseQuery)}&type=pullrequests`;

  const allUrl = prSearchUrl();
  const mergedUrl = prSearchUrl("is:merged");
  const openUrl = prSearchUrl("is:open");
  const closedUrl = prSearchUrl("is:closed is:unmerged");

  const summaryAlt = `${total} pull requests`;

  const lines = [
    `<a href="${escapeXml(allUrl)}"><picture><source media="(prefers-color-scheme: dark)" srcset="./assets/prs-dark.svg" /><source media="(prefers-color-scheme: light)" srcset="./assets/prs-light.svg" /><img src="./assets/prs-light.svg" width="${SUMMARY_WIDTH}" alt="${escapeXml(summaryAlt)}" /></picture></a><br>`,
    `<a href="${escapeXml(mergedUrl)}"><picture><source media="(prefers-color-scheme: dark)" srcset="./assets/prs-merged-dark.svg" /><source media="(prefers-color-scheme: light)" srcset="./assets/prs-merged-light.svg" /><img src="./assets/prs-merged-light.svg" height="36" alt="${data.merged} merged pull requests" /></picture></a>`,
    `<a href="${escapeXml(openUrl)}"><picture><source media="(prefers-color-scheme: dark)" srcset="./assets/prs-open-dark.svg" /><source media="(prefers-color-scheme: light)" srcset="./assets/prs-open-light.svg" /><img src="./assets/prs-open-light.svg" height="36" alt="${data.open} open pull requests" /></picture></a>`,
    `<a href="${escapeXml(closedUrl)}"><picture><source media="(prefers-color-scheme: dark)" srcset="./assets/prs-closed-dark.svg" /><source media="(prefers-color-scheme: light)" srcset="./assets/prs-closed-light.svg" /><img src="./assets/prs-closed-light.svg" height="36" alt="${data.closed} closed pull requests" /></picture></a>`,
    "",
    "<h3>Open source contributions</h3>",
    "",
  ];

  for (const item of data.items) {
    const alt = `${item.displayName}: ${item.merged} merged, ${item.open} open, ${item.closed} closed`;
    lines.push(
      `<a href="${escapeXml(item.linkUrl)}"><picture><source media="(prefers-color-scheme: dark)" srcset="./assets/repos/${item.slug}-dark.svg" /><source media="(prefers-color-scheme: light)" srcset="./assets/repos/${item.slug}-light.svg" /><img src="./assets/repos/${item.slug}-light.svg" width="${CHIP_WIDTH}" height="${CHIP_HEIGHT}" alt="${escapeXml(alt)}" /></picture></a>`
    );
  }

  return lines.join("\n");
}

function updateReadme(readmePath, username, headerText, blockContent) {
  const startMarker = "<!-- profile:start -->";
  const endMarker = "<!-- profile:end -->";
  const visitorUrl = `https://visitor-badge.laobi.icu/badge?page_id=${encodeURIComponent(username)}.${encodeURIComponent(username)}&amp;left_color=%2324292f&amp;right_color=%231f6feb&amp;left_text=visitors`;

  const defaultDoc = `<h2>
  <a href="https://github.com/${encodeURIComponent(username)}"><img align="right" alt="visitors" src="${visitorUrl}" /></a>
  <picture><source media="(prefers-color-scheme: dark)" srcset="./assets/status-dark.svg" /><source media="(prefers-color-scheme: light)" srcset="./assets/status-light.svg" /><img alt="" src="./assets/status-light.svg" width="${STATUS_SIZE}" height="${STATUS_SIZE}" align="absmiddle" /></picture>&nbsp;&nbsp;${escapeXml(headerText)}
</h2>

${startMarker}
${blockContent}
${endMarker}
`;

  if (!fs.existsSync(readmePath)) {
    fs.writeFileSync(readmePath, defaultDoc, "utf8");
    return;
  }

  const current = fs.readFileSync(readmePath, "utf8");
  const startIdx = current.indexOf(startMarker);
  const endIdx = current.indexOf(endMarker);

  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    fs.writeFileSync(readmePath, defaultDoc, "utf8");
    return;
  }

  const before = current.slice(0, startIdx + startMarker.length);
  const after = current.slice(endIdx);
  let next = `${before}\n${blockContent}\n${after}`;
  next = next.replace(
    /<h3>(\s*<a href="https:\/\/github\.com\/[^"]+"><img align="right" alt="visitors"[\s\S]*?)<\/h3>/,
    "<h2>$1</h2>"
  );
  next = next.replace(/width="16" height="16"/g, `width="${STATUS_SIZE}" height="${STATUS_SIZE}"`);
  fs.writeFileSync(readmePath, next, "utf8");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const username =
    args.user || process.env.GITHUB_USERNAME || process.env.GITHUB_REPOSITORY_OWNER || "";
  const token = args.token || process.env.GITHUB_TOKEN || "";

  if (!username) {
    console.error("Error: Missing GitHub username. Pass --user <username> or set GITHUB_USERNAME.");
    process.exit(1);
  }

  const headerText = args.header || process.env.HEADER_TEXT || "Open to build";
  const groupBy = args["group-by"] || process.env.GROUP_BY || "repo";
  const excludeOwn =
    args["exclude-own"] !== undefined
      ? args["exclude-own"] === "true"
      : process.env.EXCLUDE_OWN !== "false";
  const includePrivate =
    args["include-private"] === "true" || process.env.INCLUDE_PRIVATE === "true";
  const maxItems = Number(args["max-items"] || process.env.MAX_ITEMS || 50);
  const maxPips = Number(args["max-pips"] || process.env.MAX_PIPS || CHIP_MAX_PIPS);
  const assetsDir = args["assets-dir"] || process.env.ASSETS_DIR || "assets";
  const readmePath = args.readme || process.env.README_PATH || "README.md";

  const nodes = token
    ? await fetchGraphQLPRs(username, token)
    : await fetchRestPRs(username);

  const data = aggregatePullRequests(nodes, username, {
    groupBy,
    excludeOwn,
    includePrivate,
    maxItems,
  });

  const avatarMap = await fetchAvatarsAsDataUris(data.items);

  const reposDir = path.join(assetsDir, "repos");
  fs.mkdirSync(reposDir, { recursive: true });

  const expectedFiles = new Set();
  for (const item of data.items) {
    expectedFiles.add(`${item.slug}-light.svg`);
    expectedFiles.add(`${item.slug}-dark.svg`);
  }
  for (const file of fs.readdirSync(reposDir)) {
    if (!expectedFiles.has(file)) {
      fs.unlinkSync(path.join(reposDir, file));
    }
  }

  for (const theme of ["light", "dark"]) {
    const t = THEMES[theme];
    fs.writeFileSync(path.join(assetsDir, `status-${theme}.svg`), renderStatusSvg(theme), "utf8");
    fs.writeFileSync(path.join(assetsDir, `prs-${theme}.svg`), renderSummarySvg(data, theme), "utf8");
    fs.writeFileSync(
      path.join(assetsDir, `prs-merged-${theme}.svg`),
      renderStatePillSvg(data.merged, "merged", t.merged, theme),
      "utf8"
    );
    fs.writeFileSync(
      path.join(assetsDir, `prs-open-${theme}.svg`),
      renderStatePillSvg(data.open, "open", t.open, theme),
      "utf8"
    );
    fs.writeFileSync(
      path.join(assetsDir, `prs-closed-${theme}.svg`),
      renderStatePillSvg(data.closed, "closed", t.closed, theme),
      "utf8"
    );
    for (const item of data.items) {
      const avatarDataUri = avatarMap.get(item.ownerLogin) || null;
      fs.writeFileSync(
        path.join(reposDir, `${item.slug}-${theme}.svg`),
        renderChipSvg(item, avatarDataUri, theme, maxPips),
        "utf8"
      );
    }
  }

  const block = buildReadmeBlock(username, data, { excludeOwn });
  updateReadme(readmePath, username, headerText, block);

  console.log(
    `Generated scaled modular assets for ${username} (${data.merged} merged, ${data.open} open, ${data.closed} closed across ${data.items.length} ${groupBy}s; ${avatarMap.size} logos embedded).`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
