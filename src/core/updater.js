// ===== src/core/updater.js =====
/**
 * 幕后工坊 在线检测与原子更新模块（开源仓库 xhy1007/moka-workshop）
 * 原则：
 * 1. 启动仅异步静默比对 version.json，绝不自动覆盖本地代码；
 * 2. 必须由玩家手动点击「立即更新」才下载；
 * 3. 下载到内存/暂存槽 -> 核对长度、锚点、SHA-256 与 new Function 语法预检 -> 全部通过才原子替换并保留上版回滚；
 * 4. 启动热加载若抛出同步异常，立即自动熔断回滚，保证零白屏。
 */

const MKW_REPO_OWNER = 'xhy1007';
const MKW_REPO_NAME = 'moka-workshop';
const MKW_REPO_URL = `https://github.com/${MKW_REPO_OWNER}/${MKW_REPO_NAME}`;
const MKW_RELEASES_URL = `${MKW_REPO_URL}/releases/latest`;
const MKW_RELEASE_API_URL = `https://api.github.com/repos/${MKW_REPO_OWNER}/${MKW_REPO_NAME}/releases/latest`;
const MKW_JSDELIVR_TAGS_API_URL = `https://data.jsdelivr.com/v1/package/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}`;
const MKW_UPDATER_DB_NAME = 'ST_Moka_Updater_DB_v1';
const MKW_UPDATER_DB_VER = 1;
const MKW_UPDATER_STORE = 'bundles';
const MKW_HOT_BOOT_HINT_KEY = 'st_mkw_hot_boot_ver_v1';

const MKW_VERSION_MIRRORS = [
  `https://fastly.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@main/dist/version.json`,
  `https://testingcf.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@main/dist/version.json`,
  `https://cdn.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@main/dist/version.json`,
  `https://raw.githubusercontent.com/${MKW_REPO_OWNER}/${MKW_REPO_NAME}/main/dist/version.json`,
];

const MKW_Updater = (() => {
  let latestCheck = null;
  let checkingPromise = null;
  let updatingFlag = false;

  function readHotBootHint() {
    try {
      const host = typeof getTopWin === 'function' ? getTopWin() : window;
      return String(host?.localStorage?.getItem(MKW_HOT_BOOT_HINT_KEY) || '').trim();
    } catch {
      return '';
    }
  }

  function writeHotBootHint(ver) {
    try {
      const host = typeof getTopWin === 'function' ? getTopWin() : window;
      if (!host?.localStorage) return;
      if (ver) host.localStorage.setItem(MKW_HOT_BOOT_HINT_KEY, String(ver).trim());
      else host.localStorage.removeItem(MKW_HOT_BOOT_HINT_KEY);
    } catch {}
  }

  function hasNewerCachedHotBoot() {
    try {
      const host = typeof getTopWin === 'function' ? getTopWin() : window;
      if (host?.__MKW_HOT_BOOT_ACTIVE__ || host?.__MKW_TEST_MODE__) return false;
      const hint = readHotBootHint();
      return Boolean(hint && compareSemver(hint, EXT_VERSION) > 0);
    } catch {
      return false;
    }
  }

  function parseSemver(v) {
    const clean = String(v || '').trim().replace(/^v/i, '');
    const m = clean.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    if (!m) return [0, 0, 0];
    return [Number(m[1] || 0), Number(m[2] || 0), Number(m[3] || 0)];
  }

  function compareSemver(a, b) {
    const pa = parseSemver(a);
    const pb = parseSemver(b);
    for (let i = 0; i < 3; i += 1) {
      if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
    }
    return 0;
  }

  function getIDB() {
    try {
      const tw = typeof getTopWin === 'function' ? getTopWin() : window;
      return tw?.indexedDB || globalThis.indexedDB || null;
    } catch {
      return null;
    }
  }

  function openUpdaterDB() {
    return new Promise((resolve, reject) => {
      const idb = getIDB();
      if (!idb) return reject(new Error('IndexedDB 不可用'));
      const req = idb.open(MKW_UPDATER_DB_NAME, MKW_UPDATER_DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(MKW_UPDATER_STORE)) {
          db.createObjectStore(MKW_UPDATER_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('打开更新缓存库失败'));
    });
  }

  async function idbGetBundle(key) {
    let db = null;
    try {
      db = await openUpdaterDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(MKW_UPDATER_STORE, 'readonly');
        const req = tx.objectStore(MKW_UPDATER_STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    } finally {
      try { db?.close(); } catch {}
    }
  }

  async function idbPutBundle(key, val) {
    let db = null;
    try {
      db = await openUpdaterDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(MKW_UPDATER_STORE, 'readwrite');
        tx.objectStore(MKW_UPDATER_STORE).put(val, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error || new Error('写入更新缓存失败'));
        tx.onabort = () => reject(tx.error || new Error('写入更新缓存被中止'));
      });
      return true;
    } finally {
      try { db?.close(); } catch {}
    }
  }

  async function idbDeleteBundle(key) {
    let db = null;
    try {
      db = await openUpdaterDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(MKW_UPDATER_STORE, 'readwrite');
        tx.objectStore(MKW_UPDATER_STORE).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
      return true;
    } catch {
      return false;
    } finally {
      try { db?.close(); } catch {}
    }
  }

  const SHA256_K = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ];

  function prepareSha256State(str) {
    const utf8 = typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(String(str || ''))
      : (() => {
          const s = unescape(encodeURIComponent(String(str || '')));
          const arr = new Uint8Array(s.length);
          for (let i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
          return arr;
        })();
    const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const bitLen = utf8.length * 8;
    const paddedLen = Math.ceil((utf8.length + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(utf8);
    buf[utf8.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);
    return { H, view, paddedLen, W: new Uint32Array(64) };
  }

  function sha256CompressBlock(view, off, H, W) {
    const K = SHA256_K;
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }

  function sha256PureJsHex(str) {
    const { H, view, paddedLen, W } = prepareSha256State(str);
    for (let off = 0; off < paddedLen; off += 64) {
      sha256CompressBlock(view, off, H, W);
    }
    return H.map((x) => x.toString(16).padStart(8, '0')).join('');
  }

  async function sha256PureJsHexAsync(str, chunkBytes = 256 * 1024) {
    const { H, view, paddedLen, W } = prepareSha256State(str);
    const yieldStep = Math.max(64, Math.floor((Number(chunkBytes) || (256 * 1024)) / 64) * 64);
    let sinceYield = 0;
    for (let off = 0; off < paddedLen; off += 64) {
      sha256CompressBlock(view, off, H, W);
      sinceYield += 64;
      if (sinceYield >= yieldStep && off + 64 < paddedLen) {
        sinceYield = 0;
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    return H.map((x) => x.toString(16).padStart(8, '0')).join('');
  }

  async function computeSha256Hex(text) {
    const s = String(text || '');
    try {
      const cryptoObj = globalThis.crypto || (typeof getTopWin === 'function' ? getTopWin()?.crypto : null);
      if (cryptoObj?.subtle && typeof TextEncoder !== 'undefined') {
        const bytes = new TextEncoder().encode(s);
        const digest = await cryptoObj.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
      }
    } catch {}
    if (s.length > 512 * 1024) {
      return await sha256PureJsHexAsync(s);
    }
    return sha256PureJsHex(s);
  }

  const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

  function isValidSha256Hex(val) {
    return typeof val === 'string' && SHA256_HEX_RE.test(val.trim());
  }

  const _activeFetches = new Set();

  function dispose() {
    for (const rec of Array.from(_activeFetches)) {
      try { if (rec.timer) clearTimeout(rec.timer); } catch {}
      try { if (rec.ctrl) rec.ctrl.abort(); } catch {}
    }
    _activeFetches.clear();
  }

  async function fetchTextWithTimeout(url, timeoutMs = 4500) {
    const fetchFn = (typeof getTopWin === 'function' ? getTopWin()?.fetch : null) || globalThis.fetch;
    if (typeof fetchFn !== 'function') throw new Error('fetch 不可用');
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const rec = { ctrl, timer: null };
    rec.timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, timeoutMs) : null;
    _activeFetches.add(rec);
    try {
      const resp = await fetchFn(url, {
        method: 'GET',
        cache: 'no-store',
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (!resp || !resp.ok) throw new Error(`HTTP ${resp ? resp.status : 'ERR'}`);
      return await resp.text();
    } finally {
      if (rec.timer) clearTimeout(rec.timer);
      _activeFetches.delete(rec);
    }
  }

  function buildJsDownloadUrls(remoteInfo) {
    const ver = String(remoteInfo?.remoteVersion || remoteInfo?.version || '').trim().replace(/^v/i, '');
    const urls = [];
    if (Array.isArray(remoteInfo?.jsUrls)) {
      for (const u of remoteInfo.jsUrls) {
        if (typeof u === 'string' && /^https:\/\//i.test(u)) urls.push(u);
      }
    }
    if (ver) {
      urls.push(
        `https://fastly.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@v${ver}/dist/moka-workshop.js`,
        `https://testingcf.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@v${ver}/dist/moka-workshop.js`,
        `https://cdn.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@v${ver}/dist/moka-workshop.js`,
        `https://raw.githubusercontent.com/${MKW_REPO_OWNER}/${MKW_REPO_NAME}/v${ver}/dist/moka-workshop.js`
      );
    }
    urls.push(
      `https://fastly.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@main/dist/moka-workshop.js`,
      `https://raw.githubusercontent.com/${MKW_REPO_OWNER}/${MKW_REPO_NAME}/main/dist/moka-workshop.js`
    );
    return Array.from(new Set(urls));
  }

  async function fetchTagVersionManifest(ver, timeoutMs = 5500) {
    const cleanVer = String(ver || '').trim().replace(/^v/i, '');
    if (!cleanVer) return null;
    const tagUrls = [
      `https://fastly.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@v${cleanVer}/dist/version.json`,
      `https://testingcf.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@v${cleanVer}/dist/version.json`,
      `https://cdn.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@v${cleanVer}/dist/version.json`,
      `https://raw.githubusercontent.com/${MKW_REPO_OWNER}/${MKW_REPO_NAME}/v${cleanVer}/dist/version.json`,
    ];
    for (const u of tagUrls) {
      try {
        const raw = await fetchTextWithTimeout(u, timeoutMs);
        const data = JSON.parse(raw);
        if (data && data.version) return { data, sourceMirror: u };
      } catch {}
    }
    return null;
  }

  function parseReleaseApiPayload(raw) {
    const rel = JSON.parse(raw);
    const remoteVersion = String(rel?.tag_name || rel?.name || '').trim().replace(/^v/i, '');
    if (!remoteVersion) throw new Error('GitHub Release 缺少 tag_name');
    const bodyLines = String(rel?.body || '')
      .split(/\r?\n/)
      .map((l) => l.replace(/^[-*•\s]+/, '').trim())
      .filter((l) => l && !/^#{1,6}\s/.test(l) && !/^full changelog/i.test(l))
      .slice(0, 6);
    return {
      remoteVersion,
      changelog: bodyLines,
      releaseUrl: (typeof rel?.html_url === 'string' && /^https:\/\//i.test(rel.html_url))
        ? rel.html_url
        : MKW_RELEASES_URL,
      jsUrls: [],
      jsonUrl: '',
      sha256: '',
      size: 0,
      fromReleaseApi: true,
      sourceMirror: MKW_RELEASE_API_URL,
    };
  }

  async function checkForUpdate({ force = false, timeoutMs = 5500 } = {}) {
    if (checkingPromise && !force) return checkingPromise;
    const run = (async () => {
      const bust = `?t=${Date.now()}`;
      const tasks = [
        // 1) VPN / 海外 0 延迟实时源：GitHub Releases API
        (async () => {
          const raw = await fetchTextWithTimeout(MKW_RELEASE_API_URL, timeoutMs);
          return parseReleaseApiPayload(raw);
        })(),
        // 2) 国内直连免 VPN 实时标签源：jsDelivr Package Tags API（不受 @main 12h 缓存影响）
        (async () => {
          const raw = await fetchTextWithTimeout(MKW_JSDELIVR_TAGS_API_URL, timeoutMs);
          const data = JSON.parse(raw);
          const vers = Array.isArray(data?.versions)
            ? data.versions.map((v) => String(typeof v === 'string' ? v : (v?.version || '')).trim().replace(/^v/i, '')).filter(Boolean)
            : [];
          if (!vers.length) throw new Error('jsDelivr 标签列表为空');
          vers.sort((a, b) => compareSemver(b, a));
          return {
            remoteVersion: vers[0],
            changelog: [],
            releaseUrl: MKW_RELEASES_URL,
            jsUrls: [],
            jsonUrl: '',
            sha256: '',
            size: 0,
            fromReleaseApi: true,
            sourceMirror: MKW_JSDELIVR_TAGS_API_URL,
          };
        })(),
        // 2) 各 version.json 镜像（raw + jsDelivr 并发竞速，最终取最高版本号）
        ...MKW_VERSION_MIRRORS.map(async (base) => {
          const raw = await fetchTextWithTimeout(base + bust, timeoutMs);
          const data = JSON.parse(raw);
          const remoteVersion = String(data?.version || '').trim().replace(/^v/i, '');
          if (!remoteVersion) throw new Error('version.json 缺少 version 字段');
          return {
            remoteVersion,
            changelog: Array.isArray(data.changelog) ? data.changelog.slice(0, 6) : [],
            releaseUrl: (typeof data.releaseUrl === 'string' && /^https:\/\//i.test(data.releaseUrl))
              ? data.releaseUrl
              : MKW_RELEASES_URL,
            jsUrls: Array.isArray(data.jsUrls) ? data.jsUrls : [],
            jsonUrl: (typeof data.jsonUrl === 'string' && /^https:\/\//i.test(data.jsonUrl)) ? data.jsonUrl : '',
            sha256: String(data.sha256 || '').trim().toLowerCase(),
            size: Number(data.size || 0),
            fromReleaseApi: false,
            sourceMirror: base,
          };
        }),
      ];

      const settled = await Promise.allSettled(tasks);
      const okCandidates = [];
      let lastErr = '';
      for (const r of settled) {
        if (r.status === 'fulfilled' && r.value && r.value.remoteVersion) {
          okCandidates.push(r.value);
        } else if (r.status === 'rejected') {
          lastErr = r.reason?.message || String(r.reason || '');
        }
      }

      if (okCandidates.length) {
        // 严格按语义化版本号取最高者；同版本优先带 sha256 的 version.json
        okCandidates.sort((a, b) => {
          const cmp = compareSemver(b.remoteVersion, a.remoteVersion);
          if (cmp !== 0) return cmp;
          return (isValidSha256Hex(b.sha256) ? 1 : 0) - (isValidSha256Hex(a.sha256) ? 1 : 0);
        });
        let best = okCandidates[0];
        // 若最高版本来自 GitHub Releases API，则再按精确 tag (@vX.X.X) 拉取 version.json 补全 sha256 与中文日志（精确 tag 无旧缓存）
        if (best.fromReleaseApi || !isValidSha256Hex(best.sha256)) {
          const exact = await fetchTagVersionManifest(best.remoteVersion, timeoutMs);
          if (exact && exact.data) {
            const d = exact.data;
            best = {
              remoteVersion: best.remoteVersion,
              changelog: Array.isArray(d.changelog) && d.changelog.length ? d.changelog.slice(0, 6) : best.changelog,
              releaseUrl: (typeof d.releaseUrl === 'string' && /^https:\/\//i.test(d.releaseUrl)) ? d.releaseUrl : best.releaseUrl,
              jsUrls: Array.isArray(d.jsUrls) ? d.jsUrls : [],
              jsonUrl: (typeof d.jsonUrl === 'string' && /^https:\/\//i.test(d.jsonUrl)) ? d.jsonUrl : '',
              sha256: String(d.sha256 || '').trim().toLowerCase(),
              size: Number(d.size || 0),
              sourceMirror: exact.sourceMirror,
            };
          }
        }
        const hasUpdate = compareSemver(best.remoteVersion, EXT_VERSION) > 0;
        latestCheck = {
          ok: true,
          hasUpdate,
          currentVersion: EXT_VERSION,
          remoteVersion: best.remoteVersion,
          changelog: best.changelog || [],
          releaseUrl: best.releaseUrl || MKW_RELEASES_URL,
          jsUrls: best.jsUrls || [],
          jsonUrl: best.jsonUrl || '',
          sha256: best.sha256 || '',
          size: Number(best.size || 0),
          sourceMirror: best.sourceMirror || '',
          checkedAt: Date.now(),
        };
        return latestCheck;
      }

      latestCheck = {
        ok: false,
        hasUpdate: false,
        currentVersion: EXT_VERSION,
        remoteVersion: EXT_VERSION,
        changelog: [],
        releaseUrl: MKW_RELEASES_URL,
        error: lastErr || '全部镜像线路超时，可稍后重试或直接前往仓库下载',
        checkedAt: Date.now(),
      };
      return latestCheck;
    })();
    checkingPromise = run;
    try {
      return await run;
    } finally {
      if (checkingPromise === run) checkingPromise = null;
    }
  }

  async function validateDownloadedBundle(code, remoteInfo) {
    const text = String(code || '');
    if (text.length < 30000) {
      throw new Error(`下载内容过短(${text.length}B)，疑似镜像异常`);
    }
    if (!text.includes('__trtpWanengDispose') || /^\s*<!doctype\s+html/i.test(text)) {
      throw new Error('下载内容非有效幕后工坊脚本（已自动拦截）');
    }
    const expectedSha = typeof remoteInfo?.sha256 === 'string' ? remoteInfo.sha256.trim().toLowerCase() : '';
    if (!isValidSha256Hex(expectedSha)) {
      throw new Error('更新清单缺少有效的 SHA-256 校验摘要，已出于安全原因中止更新');
    }
    const actualHash = await computeSha256Hex(text);
    if (!actualHash || actualHash.toLowerCase() !== expectedSha) {
      throw new Error('SHA-256 完整性校验未通过（已丢弃暂存包）');
    }
    try {
      // 零执行语法预检，防止半截代码写入
      new Function(text);
    } catch (e) {
      throw new Error(`新版本语法预检失败: ${e?.message || e}`);
    }
    return true;
  }

  async function performAtomicUpdate(remoteInfo, onProgress) {
    if (updatingFlag) return { ok: false, error: '正在更新中，请稍候' };
    updatingFlag = true;
    try {
      const info = remoteInfo || latestCheck;
      if (!info || !info.remoteVersion) {
        throw new Error('缺少远端版本信息，请先检查更新');
      }
      if (compareSemver(info.remoteVersion, EXT_VERSION) <= 0) {
        throw new Error(`远端版本 v${info.remoteVersion} 未高于当前 v${EXT_VERSION}（镜像缓存尚未刷新），已取消替换`);
      }
      const expectedSha = typeof info?.sha256 === 'string' ? info.sha256.trim().toLowerCase() : '';
      if (!isValidSha256Hex(expectedSha)) {
        throw new Error('更新清单缺少有效的 SHA-256 校验摘要，已出于安全原因中止更新');
      }
      onProgress?.(20, '1/3 正在后台下载新版到暂存区...');
      const urls = buildJsDownloadUrls(info);
      let downloaded = '';
      let lastErr = '';
      for (const u of urls) {
        try {
          const candidate = await fetchTextWithTimeout(u, 30000);
          onProgress?.(65, '2/3 正在核对 SHA-256 完整性与语法预检...');
          await validateDownloadedBundle(candidate, info);
          downloaded = candidate;
          break;
        } catch (e) {
          lastErr = e?.message || String(e);
        }
      }
      if (!downloaded) {
        throw new Error(`下载或校验失败(${lastErr || '网络超时'})，旧版保持原样未改动`);
      }

      onProgress?.(90, '3/3 正在原子替换缓存并保留旧版回滚...');
      const newRec = {
        version: info.remoteVersion,
        scriptId: 'st-waneng-assistant-137',
        code: downloaded,
        sha256: expectedSha,
        savedAt: Date.now(),
      };
      // 先写暂存槽，再备份当前激活版，最后原子切换 active
      await idbPutBundle('pending', newRec);
      const curActive = await idbGetBundle('active');
      if (curActive && curActive.code) {
        await idbPutBundle('prev', curActive);
      }
      await idbPutBundle('active', newRec);
      await idbDeleteBundle('pending');
      writeHotBootHint(info.remoteVersion);

      onProgress?.(100, `已原子更新至 v${info.remoteVersion}，刷新页面即可生效`);
      return { ok: true, version: info.remoteVersion };
    } catch (e) {
      await idbDeleteBundle('pending');
      return { ok: false, error: e?.message || String(e) };
    } finally {
      updatingFlag = false;
    }
  }

  async function tryHotBootCachedBundle() {
    try {
      const host = typeof getTopWin === 'function' ? getTopWin() : window;
      if (host.__MKW_HOT_BOOT_ACTIVE__) return false;
      let hotBootDisabled = Boolean(host && host.__MKW_DISABLE_HOT_BOOT__ === true);
      if (!hotBootDisabled) {
        try { hotBootDisabled = localStorage.getItem('mkw_disable_hot_boot') === '1'; } catch {}
      }
      if (hotBootDisabled) {
        writeHotBootHint('');
        return false;
      }
      const active = await idbGetBundle('active');
      const activeVersion = typeof active?.version === 'string' ? active.version.trim() : '';
      const activeCode = typeof active?.code === 'string' ? active.code : '';
      const activeScriptId = typeof active?.scriptId === 'string'
        ? active.scriptId.trim()
        : (typeof active?.id === 'string' ? active.id.trim() : '');
      const hasValidSemver = /^\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.]+)?$/.test(activeVersion);
      if (!activeCode || !activeVersion || !hasValidSemver) {
        writeHotBootHint('');
        return false;
      }
      if (activeScriptId && activeScriptId !== 'st-waneng-assistant-137') {
        console.warn('[幕后工坊] 缓存新版脚本标识不匹配，已拒绝热启动并清理:', activeScriptId);
        await idbDeleteBundle('active');
        writeHotBootHint('');
        return false;
      }
      if (compareSemver(activeVersion, EXT_VERSION) <= 0) {
        writeHotBootHint('');
        return false;
      }
      if (
        activeCode.length < 20000
        || !activeCode.includes('__trtpWanengDispose')
        || !activeCode.includes('st-waneng-assistant-137')
        || /^\s*<!doctype\s+html/i.test(activeCode)
      ) {
        console.warn('[幕后工坊] 缓存新版内容特征校验未通过，已拒绝热启动并清理');
        await idbDeleteBundle('active');
        writeHotBootHint('');
        return false;
      }

      const activeExpectedSha = typeof active.sha256 === 'string' ? active.sha256.trim().toLowerCase() : '';
      const activeActualSha = isValidSha256Hex(activeExpectedSha) ? (await computeSha256Hex(activeCode)) : '';
      if (!activeActualSha || activeActualSha.toLowerCase() !== activeExpectedSha) {
        console.warn('[幕后工坊] 缓存新版缺少有效 SHA-256 或完整性校验失败，已自动回滚旧版');
        const prev = await idbGetBundle('prev');
        if (prev && prev.code && compareSemver(prev.version, EXT_VERSION) > 0 && isValidSha256Hex(prev.sha256)) {
          await idbPutBundle('active', prev);
          writeHotBootHint(prev.version);
        } else {
          await idbDeleteBundle('active');
          writeHotBootHint('');
        }
        return false;
      }

      host.__MKW_HOT_BOOT_ACTIVE__ = active.version;
      try {
        new Function(active.code)();
        return true;
      } catch (err) {
        console.warn('[幕后工坊] 缓存新版启动失败，自动回滚旧版:', err);
        delete host.__MKW_HOT_BOOT_ACTIVE__;
        const prev = await idbGetBundle('prev');
        if (prev && prev.code && compareSemver(prev.version, EXT_VERSION) > 0 && isValidSha256Hex(prev.sha256)) {
          await idbPutBundle('active', prev);
          writeHotBootHint(prev.version);
        } else {
          await idbDeleteBundle('active');
          writeHotBootHint('');
        }
        return false;
      }
    } catch {
      return false;
    }
  }

  function buildJsonDownloadUrls(remoteInfo) {
    const ver = String(remoteInfo?.remoteVersion || remoteInfo?.version || '').trim().replace(/^v/i, '');
    const urls = [];
    if (ver) {
      urls.push(
        `https://fastly.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@v${ver}/dist/moka-workshop.json`,
        `https://testingcf.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@v${ver}/dist/moka-workshop.json`,
        `https://cdn.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@v${ver}/dist/moka-workshop.json`,
        `https://raw.githubusercontent.com/${MKW_REPO_OWNER}/${MKW_REPO_NAME}/v${ver}/dist/moka-workshop.json`,
        `https://github.com/${MKW_REPO_OWNER}/${MKW_REPO_NAME}/releases/download/v${ver}/moka-workshop.json`
      );
    }
    urls.push(
      `https://fastly.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@main/dist/moka-workshop.json`,
      `https://testingcf.jsdelivr.net/gh/${MKW_REPO_OWNER}/${MKW_REPO_NAME}@main/dist/moka-workshop.json`,
      `https://raw.githubusercontent.com/${MKW_REPO_OWNER}/${MKW_REPO_NAME}/main/dist/moka-workshop.json`
    );
    return Array.from(new Set(urls));
  }

  let _downloadingJsonPkg = false;
  async function downloadLatestJsonPackage(remoteInfo) {
    if (_downloadingJsonPkg) return { ok: false, error: '正在拉取最新安装包，请勿重复点击' };
    _downloadingJsonPkg = true;
    try {
      return await _downloadLatestJsonPackageInner(remoteInfo);
    } finally {
      _downloadingJsonPkg = false;
    }
  }
  async function _downloadLatestJsonPackageInner(remoteInfo) {
    let info = remoteInfo || latestCheck;
    if (!info || !info.remoteVersion || compareSemver(info.remoteVersion, EXT_VERSION) < 0) {
      try {
        const checked = await checkForUpdate({ force: true, timeoutMs: 6000 });
        if (checked && checked.ok) info = checked;
      } catch {}
    }
    const remoteVer = String(info?.remoteVersion || '').trim().replace(/^v/i, '');
    if (remoteVer && compareSemver(remoteVer, EXT_VERSION) < 0) {
      try { (typeof getTopWin === 'function' ? getTopWin() : window).open(MKW_RELEASES_URL, '_blank', 'noopener'); } catch { window.open(MKW_RELEASES_URL, '_blank', 'noopener'); }
      return { ok: false, fallbackOpened: true, error: `镜像缓存仍为旧版 v${remoteVer}，已打开 GitHub 最新发布页` };
    }
    const ver = remoteVer || EXT_VERSION;
    const urls = buildJsonDownloadUrls({ ...info, remoteVersion: ver });
    let rawJson = '';
    for (const u of urls) {
      try {
        const txt = await fetchTextWithTimeout(u, 30000);
        const parsed = JSON.parse(txt);
        const pkgVerMatch = String(parsed?.name || '').match(/(\d+\.\d+\.\d+)/);
        if (pkgVerMatch && compareSemver(pkgVerMatch[1], EXT_VERSION) < 0) continue;
        if (parsed && parsed.type === 'script' && typeof parsed.content === 'string' && parsed.content.length > 50000) {
          rawJson = txt;
          break;
        }
      } catch {}
    }
    if (!rawJson) {
      const fallbackUrl = (info && info.jsonUrl) || (info && info.releaseUrl) || MKW_RELEASES_URL;
      try { (typeof getTopWin === 'function' ? getTopWin() : window).open(fallbackUrl, '_blank', 'noopener'); } catch { window.open(fallbackUrl, '_blank', 'noopener'); }
      return { ok: false, fallbackOpened: true, error: '镜像拉取超时，已打开 GitHub 下载页' };
    }
    try {
      const tw = typeof getTopWin === 'function' ? getTopWin() : window;
      const doc = tw.document || document;
      const blob = new Blob([rawJson], { type: 'application/json;charset=utf-8' });
      const blobUrl = (tw.URL || URL).createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = blobUrl;
      a.download = `幕后工坊${ver}.json`;
      a.style.display = 'none';
      doc.body.appendChild(a);
      a.click();
      setTimeout(() => {
        try { a.remove(); } catch {}
        try { (tw.URL || URL).revokeObjectURL(blobUrl); } catch {}
      }, 2500);
      return { ok: true, filename: `幕后工坊${ver}.json`, version: ver };
    } catch (e) {
      return { ok: false, error: e?.message || '触发本地下载失败' };
    }
  }

  return {
    REPO_URL: MKW_REPO_URL,
    RELEASES_URL: MKW_RELEASES_URL,
    VERSION_MIRRORS: MKW_VERSION_MIRRORS,
    compareSemver,
    computeSha256Hex,
    sha256PureJsHex,
    sha256PureJsHexAsync,
    validateDownloadedBundle,
    checkForUpdate,
    performAtomicUpdate,
    downloadLatestJsonPackage,
    dispose,
    hasNewerCachedHotBoot,
    tryHotBootCachedBundle,
    getLatestCheck: () => latestCheck,
    isUpdating: () => updatingFlag,
  };
})();
