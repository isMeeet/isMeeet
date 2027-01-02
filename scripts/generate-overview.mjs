#!/usr/bin/env node
/**
 * Generates light and dark static SVGs for a GitHub profile README
 * matching Design 02 ("Open to build" status header + PR dot matrix + repo chips).
 *
 * Zero external dependencies. Requires Node 20+.
 */

import fs from "node:fs";
import path from "node:path";

const WIDTH = 728;
const PADDING = 18;
const INNER_WIDTH = WIDTH - PADDING * 2;
const MATRIX_COLS = 30;
const MATRIX_MAX_ROWS = 6;
const MATRIX_CAPACITY = MATRIX_COLS * MATRIX_MAX_ROWS; // 180

const THEMES = {
  dark: {
    cardBg: "#0d1117",
    cardBorder: "#30363d",
    surfaceBg: "#161b22",
    surfaceBorder: "#30363d",
    chipBg: "#0d1117",
    chipMonoBg: "#161b22",
    fg: "#e6edf3",
    muted: "#8b949e",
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
    chipBg: "#ffffff",
    chipMonoBg: "#f6f8fa",
    fg: "#1f2328",
    muted: "#656d76",
    merged: "#2563eb",
    open: "#16a34a",
    closed: "#dc2626",
    emptyStroke: "#d0d7de",
  },
};

const DEMO_DATA = {
  merged: 159,
  open: 14,
  closed: 4,
  visitors: 1069,
  items: [
    { name: "b-editor", merged: 11, open: 0, closed: 0 },
    { name: "redcell", merged: 10, open: 0, closed: 0 },
    { name: "Higher-Kinded-J", merged: 10, open: 0, closed: 0 },
    { name: "Cheaper Inference", merged: 9, open: 0, closed: 0 },
    { name: "BrekkyLab", merged: 8, open: 0, closed: 0 },
    { name: "llmmanorg", merged: 7, open: 0, closed: 0 },
    { name: "patchscope", merged: 6, open: 0, closed: 0 },
    { name: "Stigmer", merged: 6, open: 0, closed: 0 },
    { name: "oss-scout", merged: 6, open: 0, closed: 0 },
    { name: "LLM4S", merged: 4, open: 0, closed: 0 },
    { name: "LangChain", merged: 3, open: 1, closed: 0 },
    { name: "Kept", merged: 2, open: 0, closed: 2 },
    { name: "Microsoft", merged: 0, open: 4, closed: 0 },
    { name: "ChunkHound", merged: 1, open: 1, closed: 0 },
    { name: "HeroUI", merged: 2, open: 0, closed: 0 },
    { name: "Nushell Project", merged: 2, open: 0, closed: 0 },
    { name: "Codewhale", merged: 1, open: 0, closed: 1 },
    { name: "Nous Research", merged: 0, open: 1, closed: 0 },
  ],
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

/**
 * Estimates rendered text width in px for GitHub system sans/mono fonts
 * so chip wrapping and right-aligned numbers never overlap.
 */
function estimateTextWidth(text, fontSize, isMono = false) {
  if (isMono) {
    return text.length * fontSize * 0.62;
  }
  let width = 0;
  for (const ch of text) {
    if ("ilIjft.,;:|!'` ".includes(ch)) width += fontSize * 0.32;
    else if ("mwMW@%&".includes(ch)) width += fontSize * 0.84;
    else if (ch >= "A" && ch <= "Z") width += fontSize * 0.68;
    else if (ch >= "0" && ch <= "9") width += fontSize * 0.58;
    else if (ch === "-" || ch === "_") width += fontSize * 0.46;
    else width += fontSize * 0.56;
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
              isPrivate
              owner {
                login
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
        "User-Agent": "github-overview-svg-generator",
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
          "User-Agent": "github-overview-svg-generator",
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
            isPrivate: false,
            owner: { login: owner },
          },
        });
      }
      if (items.length < 100 || nodes.length >= 1000) break;
      page++;
    }
  }
  return nodes;
}

async function fetchTrafficViews(username, token) {
  if (!token) return null;
  try {
    const res = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(username)}/${encodeURIComponent(username)}/traffic/views`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "github-overview-svg-generator",
        },
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data.count === "number" ? data.count : null;
  } catch {
    return null;
  }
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

    const key = groupBy === "repo" ? repo.name : ownerLogin;
    if (!groups.has(key)) {
      groups.set(key, { name: key, merged: 0, open: 0, closed: 0 });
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
    return a.name.localeCompare(b.name);
  });

  const overflowCount = Math.max(0, sorted.length - maxItems);
  const items = sorted.slice(0, maxItems);

  return { merged, open, closed, items, totalRepos: sorted.length, overflowCount };
}

/**
 * Scales counts into dot slots using largest-remainder allocation while ensuring
 * any non-zero category stays visible with at least 1 dot.
 */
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

function buildMatrixDots(merged, open, closed) {
  const total = merged + open + closed;
  const rows =
    total <= MATRIX_CAPACITY
      ? Math.max(1, Math.ceil(Math.max(total, MATRIX_COLS) / MATRIX_COLS))
      : MATRIX_MAX_ROWS;
  const slotCount = rows * MATRIX_COLS;
  const [mDots, oDots, cDots] = allocateCounts([merged, open, closed], MATRIX_CAPACITY);

  return { rows, slotCount, mDots, oDots, cDots };
}

function layoutChips(items, overflowCount, maxPips) {
  const chipH = 26;
  const gapX = 6;
  const gapY = 6;
  const chips = [];

  let cursorX = 0;
  let cursorY = 0;

  const list = [...items];
  if (overflowCount > 0) {
    list.push({ name: `+${overflowCount} more`, merged: 0, open: 0, closed: 0, isOverflow: true });
  }

  for (const item of list) {
    const total = item.merged + item.open + item.closed;
    let pips = { m: item.merged, o: item.open, c: item.closed, extraText: "" };
    if (total > maxPips) {
      const [m, o, c] = allocateCounts([item.merged, item.open, item.closed], maxPips);
      pips = { m, o, c, extraText: `+${total - maxPips}` };
    }
    const pipCount = pips.m + pips.o + pips.c;
    const pipsWidth = pipCount > 0 ? pipCount * 5 + (pipCount - 1) * 2 : 0;
    const extraWidth = pips.extraText ? 4 + estimateTextWidth(pips.extraText, 10, true) : 0;
    const labelWidth = estimateTextWidth(item.name, 11.5, false);

    // Layout inside chip: 8px left pad + [15px initial + 6px gap] + label + [6px gap + pips + extra] + 8px right pad
    const initialPart = item.isOverflow ? 0 : 15 + 6;
    const pipsPart = pipCount > 0 ? 6 + pipsWidth + extraWidth : 0;
    const chipW = Math.ceil(8 + initialPart + labelWidth + pipsPart + 8);

    if (cursorX > 0 && cursorX + chipW > INNER_WIDTH) {
      cursorX = 0;
      cursorY += chipH + gapY;
    }

    chips.push({
      item,
      pips,
      x: cursorX,
      y: cursorY,
      w: Math.min(chipW, INNER_WIDTH),
      h: chipH,
    });

    cursorX += chipW + gapX;
  }

  const totalHeight = chips.length > 0 ? cursorY + chipH : 0;
  return { chips, totalHeight };
}

function renderSvg(data, themeName, options) {
  const t = THEMES[themeName];
  const { headerText, badgeLabel, badgeValue, maxPips } = options;
  const total = data.merged + data.open + data.closed;

  const matrix = buildMatrixDots(data.merged, data.open, data.closed);
  const dotSize = 5;
  const dotGap = 2.5;
  const matrixW = MATRIX_COLS * dotSize + (MATRIX_COLS - 1) * dotGap; // 222.5
  const matrixH = matrix.rows * dotSize + (matrix.rows - 1) * dotGap;
  const summaryPadY = 14;
  const summaryContentH = Math.max(54, matrixH);
  const summaryH = summaryContentH + summaryPadY * 2;

  const headerY = PADDING;
  const summaryY = headerY + 42;
  const secLabelY = summaryY + summaryH + 22;
  const chipsStartY = secLabelY + 12;

  const chipLayout = layoutChips(data.items, data.overflowCount || 0, maxPips);
  const totalHeight = chipsStartY + (chipLayout.totalHeight || 24) + PADDING;

  const sans =
    "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
  const mono =
    "ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, Liberation Mono, monospace";

  // Badge on top-right
  let badgeSvg = "";
  if (badgeValue !== null && badgeValue !== undefined && badgeValue !== "") {
    const labelStr = badgeLabel ? `${badgeLabel} ` : "";
    const valStr = String(badgeValue);
    const labelW = estimateTextWidth(labelStr, 11, true);
    const valW = estimateTextWidth(valStr, 11, true);
    const badgeW = Math.ceil(20 + labelW + valW);
    const badgeX = WIDTH - PADDING - badgeW;
    const badgeY = headerY + 2;
    badgeSvg = `
    <g transform="translate(${badgeX}, ${badgeY})">
      <rect width="${badgeW}" height="24" rx="12" fill="${t.surfaceBg}" stroke="${t.surfaceBorder}" stroke-width="1"/>
      <text x="10" y="16" font-family="${mono}" font-size="11" fill="${t.muted}">${escapeXml(labelStr)}<tspan font-weight="600" fill="${t.fg}">${escapeXml(valStr)}</tspan></text>
    </g>`;
  }

  // Matrix dots
  const matrixX = INNER_WIDTH - matrixW - 14;
  const matrixY = (summaryH - matrixH) / 2;
  const dotsParts = [];
  for (let i = 0; i < matrix.slotCount; i++) {
    const col = i % MATRIX_COLS;
    const row = Math.floor(i / MATRIX_COLS);
    const cx = (col * (dotSize + dotGap) + dotSize / 2).toFixed(1);
    const cy = (row * (dotSize + dotGap) + dotSize / 2).toFixed(1);
    const r = (dotSize / 2).toFixed(1);

    if (i < matrix.mDots) {
      dotsParts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${t.merged}"/>`);
    } else if (i < matrix.mDots + matrix.oDots) {
      dotsParts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${t.open}"/>`);
    } else if (i < matrix.mDots + matrix.oDots + matrix.cDots) {
      dotsParts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${t.closed}"/>`);
    } else {
      dotsParts.push(
        `<circle cx="${cx}" cy="${cy}" r="2" fill="none" stroke="${t.emptyStroke}" stroke-width="1"/>`
      );
    }
  }

  // Legend items with exact horizontal positions
  const legendItems = [
    { color: t.merged, count: String(data.merged), label: "merged" },
    { color: t.open, count: String(data.open), label: "open" },
    { color: t.closed, count: String(data.closed), label: "closed" },
  ];
  let lx = 0;
  const legendParts = [];
  for (const leg of legendItems) {
    const countW = estimateTextWidth(leg.count, 11, false);
    const labelW = estimateTextWidth(leg.label, 11, false);
    legendParts.push(
      `<circle cx="${(lx + 3.5).toFixed(1)}" cy="4" r="3.5" fill="${leg.color}"/>`,
      `<text x="${(lx + 11).toFixed(1)}" y="7.5" font-family="${sans}" font-size="11" fill="${t.fg}" font-weight="600">${escapeXml(leg.count)} <tspan font-weight="400" fill="${t.muted}">${escapeXml(leg.label)}</tspan></text>`
    );
    lx += 11 + countW + 4 + labelW + 14;
  }

  const totalStr = String(total);
  const totalWidth = estimateTextWidth(totalStr, 30, false);

  // Chips
  const chipParts = [];
  for (const c of chipLayout.chips) {
    const { item, pips, x, y, w, h } = c;
    const cx = PADDING + x;
    const cy = chipsStartY + y;

    if (item.isOverflow) {
      chipParts.push(`
      <g transform="translate(${cx}, ${cy})">
        <rect width="${w}" height="${h}" rx="6" fill="${t.surfaceBg}" stroke="${t.surfaceBorder}" stroke-width="1"/>
        <text x="8" y="16.5" font-family="${mono}" font-size="11" fill="${t.muted}">${escapeXml(item.name)}</text>
      </g>`);
      continue;
    }

    const initial = item.name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 1).toUpperCase() || "R";
    const labelX = 8 + 15 + 6;
    const labelW = estimateTextWidth(item.name, 11.5, false);
    let pipX = labelX + labelW + 6;

    const pipSvg = [];
    const drawPips = (count, color) => {
      for (let i = 0; i < count; i++) {
        pipSvg.push(
          `<circle cx="${(pipX + 2.5).toFixed(1)}" cy="${(h / 2).toFixed(1)}" r="2.5" fill="${color}"/>`
        );
        pipX += 7;
      }
    };
    drawPips(pips.m, t.merged);
    drawPips(pips.o, t.open);
    drawPips(pips.c, t.closed);

    let extraSvg = "";
    if (pips.extraText) {
      extraSvg = `<text x="${(pipX + 1).toFixed(1)}" y="16.5" font-family="${mono}" font-size="10" fill="${t.muted}">${escapeXml(pips.extraText)}</text>`;
    }

    chipParts.push(`
    <g transform="translate(${cx}, ${cy})">
      <rect width="${w}" height="${h}" rx="6" fill="${t.chipBg}" stroke="${t.cardBorder}" stroke-width="1"/>
      <rect x="8" y="5.5" width="15" height="15" rx="3" fill="${t.chipMonoBg}"/>
      <text x="15.5" y="16.2" text-anchor="middle" font-family="${mono}" font-size="9" font-weight="600" fill="${t.muted}">${escapeXml(initial)}</text>
      <text x="${labelX}" y="16.8" font-family="${sans}" font-size="11.5" fill="${t.fg}">${escapeXml(item.name)}</text>
      ${pipSvg.join("")}
      ${extraSvg}
    </g>`);
  }

  const emptyStateSvg =
    chipLayout.chips.length === 0
      ? `<text x="${PADDING}" y="${chipsStartY + 14}" font-family="${sans}" font-size="12" fill="${t.muted}">No public pull requests found yet.</text>`
      : "";

  const summaryTextY = (summaryH - 50) / 2;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${totalHeight}" viewBox="0 0 ${WIDTH} ${totalHeight}" role="img" aria-label="${escapeXml(headerText)} — ${total} pull requests">
  <title>${escapeXml(headerText)} — ${total} pull requests</title>
  <rect x="0.5" y="0.5" width="${WIDTH - 1}" height="${totalHeight - 1}" rx="10" fill="${t.cardBg}" stroke="${t.cardBorder}" stroke-width="1"/>

  <!-- Header -->
  <g transform="translate(${PADDING}, ${headerY})">
    <circle cx="9" cy="14" r="7" fill="${t.surfaceBg}" stroke="${t.surfaceBorder}" stroke-width="1"/>
    <circle cx="9" cy="14" r="3.5" fill="${t.open}"/>
    <text x="24" y="19.5" font-family="${sans}" font-size="17" font-weight="600" letter-spacing="-0.25" fill="${t.fg}">${escapeXml(headerText)}</text>
  </g>
  ${badgeSvg}

  <!-- Summary Card -->
  <g transform="translate(${PADDING}, ${summaryY})">
    <rect width="${INNER_WIDTH}" height="${summaryH}" rx="8" fill="${t.surfaceBg}" stroke="${t.surfaceBorder}" stroke-width="1"/>
    <g transform="translate(14, ${summaryTextY})">
      <text x="0" y="28" font-family="${sans}" font-size="30" font-weight="700" letter-spacing="-0.6" fill="${t.fg}">${escapeXml(totalStr)}</text>
      <text x="${(totalWidth + 10).toFixed(1)}" y="28" font-family="${sans}" font-size="12" fill="${t.muted}">pull requests</text>
      <g transform="translate(0, 40)">
        ${legendParts.join("\n        ")}
      </g>
    </g>
    <g transform="translate(${matrixX.toFixed(1)}, ${matrixY.toFixed(1)})">
      ${dotsParts.join("")}
    </g>
  </g>

  <!-- Contributions Section -->
  <text x="${PADDING}" y="${secLabelY}" font-family="${sans}" font-size="11" font-weight="600" letter-spacing="0.65" fill="${t.muted}">OPEN SOURCE CONTRIBUTIONS</text>
  ${chipParts.join("")}
  ${emptyStateSvg}
</svg>
`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const isDemo = args.demo === "true" || process.env.DEMO === "true";
  const username =
    args.user || process.env.GITHUB_USERNAME || process.env.GITHUB_REPOSITORY_OWNER || "";
  const token = args.token || process.env.GITHUB_TOKEN || "";
  const trafficToken = process.env.TRAFFIC_TOKEN || token;

  const headerText = args.header || process.env.HEADER_TEXT || "Open to build";
  const groupBy = args["group-by"] || process.env.GROUP_BY || "owner";
  const excludeOwn =
    args["exclude-own"] === "true" || process.env.EXCLUDE_OWN === "true";
  const includePrivate =
    args["include-private"] === "true" || process.env.INCLUDE_PRIVATE === "true";
  const maxItems = Number(args["max-items"] || process.env.MAX_ITEMS || 45);
  const maxPips = Number(args["max-pips"] || process.env.MAX_PIPS || 12);
  const outDir = args["out-dir"] || process.env.OUT_DIR || "dist";
  const hideBadge =
    args["hide-badge"] === "true" || process.env.HIDE_BADGE === "true";

  let data;
  let visitors = args.visitors || process.env.VISITORS || null;

  if (isDemo) {
    data = DEMO_DATA;
    if (!visitors) visitors = DEMO_DATA.visitors;
  } else {
    if (!username) {
      console.error(
        "Error: Missing GitHub username. Pass --user <username> or set GITHUB_USERNAME, or pass --demo."
      );
      process.exit(1);
    }

    const nodes = token
      ? await fetchGraphQLPRs(username, token)
      : await fetchRestPRs(username);

    data = aggregatePullRequests(nodes, username, {
      groupBy,
      excludeOwn,
      includePrivate,
      maxItems,
    });

    if (!visitors && !hideBadge && trafficToken) {
      visitors = await fetchTrafficViews(username, trafficToken);
    }
  }

  let badgeLabel = "";
  let badgeValue = null;
  if (!hideBadge) {
    if (visitors !== null && visitors !== undefined && visitors !== "") {
      badgeLabel = "visitors";
      badgeValue = visitors;
    } else if (data.totalRepos !== undefined) {
      badgeLabel = groupBy === "repo" ? "repos" : "orgs";
      badgeValue = data.totalRepos;
    }
  }

  fs.mkdirSync(outDir, { recursive: true });

  const renderOpts = { headerText, badgeLabel, badgeValue, maxPips };
  const darkSvg = renderSvg(data, "dark", renderOpts);
  const lightSvg = renderSvg(data, "light", renderOpts);

  const darkPath = path.join(outDir, "overview-dark.svg");
  const lightPath = path.join(outDir, "overview-light.svg");
  fs.writeFileSync(darkPath, darkSvg, "utf8");
  fs.writeFileSync(lightPath, lightSvg, "utf8");

  console.log(
    `Generated ${lightPath} and ${darkPath} (${data.merged} merged, ${data.open} open, ${data.closed} closed across ${data.items.length} groups).`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
