// @ts-check
"use strict";

/* ==========================================================================
   Types
   ========================================================================== */
/**
 * @typedef {"UA"|"RU"|"KZ"|"UZ"} CountryCode
 * @typedef {{name:string,url:string,country:CountryCode,ux:string,transformation:string,model:string,loyalty:string,partnerships:string,flow:string[]}} Company
 * @typedef {{category:string,title:string,description:string,impact:"Critical"|"High"|"Medium",effort:"High"|"Medium"|"Low"}} Initiative
 * @typedef {{gap:string,level:"Критично"|"Важно"|"Уточнить",risk:string,recommendation:string,kpi:string}} Gap
 * @typedef {{name:string,role:string,detail:string}} Actor
 * @typedef {{step:string,client:string,platform:string,partner:string}} JourneyStep
 * @typedef {{id:string,name:string,icon:string,tag:string,description:string,usesTemplate:boolean,templateLabel?:string,
 *   challenge:string,initiatives:Initiative[],gaps:Gap[],actors:Actor[],journey:JourneyStep[],companies:Company[]}} Domain
 * @typedef {"confirmed"|"partial"|"refuted"|"notFound"} VerificationStatus
 * @typedef {{domainId:string,country:CountryCode|"all",tab:TabId,query:string}} AppState
 * @typedef {"strategy"|"cases"|"flows"|"matrix"|"quality"} TabId
 */

/* ==========================================================================
   Constants
   ========================================================================== */
const STORAGE_KEY = "atlas-checklist-v1";
const SEARCH_DEBOUNCE_MS = 150;
const DEFAULT_DOMAIN_ID = "banking";

/** @type {{id:TabId,label:string}[]} */
const TABS = [
  { id: "strategy", label: "Стратегия" },
  { id: "cases", label: "Кейсы" },
  { id: "flows", label: "Потоки" },
  { id: "matrix", label: "BA-матрица" },
  { id: "quality", label: "Качество данных" },
];

const IMPACT_LABEL = { Critical: "критичный", High: "высокий", Medium: "средний" };
const EFFORT_LABEL = { High: "высокие", Medium: "средние", Low: "низкие" };
const GAP_TAG = { "Критично": "danger", "Важно": "warn", "Уточнить": "neutral" };
const VERIFICATION_LABEL = { confirmed: "подтверждено", partial: "частично", refuted: "не подтверждено", notFound: "не найдено" };
const VERIFICATION_TAG = { confirmed: "ok", partial: "warn", refuted: "danger", notFound: "neutral" };

/* ==========================================================================
   Utilities
   ========================================================================== */
/** @param {unknown} value */
const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);

/** @param {string} url */
const getHost = (url) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/.*$/, "");

/** Some source records point to a Google search instead of the company site. */
const isPlaceholderUrl = (/** @type {string} */ url) => url.includes("google.com/search");

const formatNumber = (/** @type {number} */ n) => Math.round(n).toLocaleString("ru-RU");

/** @template {(...args:any[])=>void} F @param {F} fn @param {number} wait */
function debounce(fn, wait) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), wait); };
}

/** Wraps localStorage so the app keeps working where storage is blocked. */
const storage = {
  /** @param {string} key */
  read(key) {
    try { return JSON.parse(localStorage.getItem(key) ?? "null"); }
    catch (error) { console.warn("Storage read failed:", error); return null; }
  },
  /** @param {string} key @param {unknown} value */
  write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch (error) { console.warn("Storage write failed:", error); }
  },
};

/** @param {string} id */
const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/* ==========================================================================
   Data
   ========================================================================== */
/** Reads the embedded JSON dataset. */
function loadAtlasData() {
  const source = byId("atlas-data").textContent ?? "";
  try {
    return JSON.parse(source);
  } catch (error) {
    console.error("Atlas data is not valid JSON:", error);
    throw new Error("Не удалось прочитать данные атласа");
  }
}

/** Fills template-based domains with the shared template (the source data repeats it). */
function applyTemplate(rawDomain, template) {
  if (!rawDomain.usesTemplate) return rawDomain;
  const label = rawDomain.templateLabel ?? rawDomain.name;
  const fill = (/** @type {string} */ text) => text.replace("{label}", label);
  return {
    ...rawDomain,
    challenge: template.challenge,
    initiatives: template.initiatives.map((item) => ({ ...item, title: fill(item.title) })),
    gaps: template.gaps.map((item) => ({ ...item, gap: fill(item.gap) })),
    actors: template.actors,
    journey: template.journey,
  };
}

/** Maps each site host to the domains that list it, to flag cross-domain duplicates. */
function buildDuplicateIndex(/** @type {Domain[]} */ domains) {
  /** @type {Map<string,{domain:Domain,company:Company}[]>} */
  const index = new Map();
  for (const domain of domains) {
    for (const company of domain.companies) {
      if (isPlaceholderUrl(company.url)) continue;
      const host = getHost(company.url);
      index.set(host, [...(index.get(host) ?? []), { domain, company }]);
    }
  }
  return index;
}

const ATLAS = loadAtlasData();
/** @type {Domain[]} */
const DOMAINS = ATLAS.domains.map((d) => applyTemplate(d, ATLAS.template));
/** @type {Record<CountryCode,string>} */
const COUNTRIES = ATLAS.countries;
const VERIFICATION = ATLAS.verification;
const DUPLICATES = buildDuplicateIndex(DOMAINS);

const TOTAL_COMPANIES = DOMAINS.reduce((sum, d) => sum + d.companies.length, 0);
const TEMPLATE_DOMAIN_COUNT = DOMAINS.filter((d) => d.usesTemplate).length;
const PLACEHOLDER_COUNT = DOMAINS.flatMap((d) => d.companies).filter((c) => isPlaceholderUrl(c.url)).length;
const DUPLICATE_SITE_COUNT = [...DUPLICATES.values()].filter((list) => new Set(list.map((x) => x.domain.id)).size > 1).length;

/** @param {string} id */
const findDomain = (id) => DOMAINS.find((d) => d.id === id) ?? DOMAINS[0];

/** Other domains where the same company site appears. */
function getOtherListings(/** @type {Domain} */ domain, /** @type {Company} */ company) {
  return (DUPLICATES.get(getHost(company.url)) ?? []).filter((x) => x.domain.id !== domain.id);
}

/** @returns {[VerificationStatus,string]|null} */
function getVerification(/** @type {Domain} */ domain, /** @type {Company} */ company) {
  return domain.id === "insurtech" ? VERIFICATION.results[company.name] ?? null : null;
}

/* ==========================================================================
   State (immutable updates + URL hash for the domain)
   ========================================================================== */
/** @type {AppState} */
let state = {
  domainId: readDomainFromHash() ?? DEFAULT_DOMAIN_ID,
  country: "all",
  tab: "strategy",
  query: "",
};
/** @type {Record<string,boolean>} */
let checklist = storage.read(STORAGE_KEY) ?? {};

function readDomainFromHash() {
  const id = location.hash.slice(1);
  return DOMAINS.some((d) => d.id === id) ? id : null;
}

/** @param {Partial<AppState>} patch */
function setState(patch) {
  const previous = state;
  state = { ...state, ...patch };
  if (patch.domainId && patch.domainId !== previous.domainId && location.hash.slice(1) !== patch.domainId) {
    history.replaceState(null, "", `#${patch.domainId}`);
  }
  render(previous);
}

/* ==========================================================================
   Selectors
   ========================================================================== */
const currentDomain = () => findDomain(state.domainId);

function matchesQuery(/** @type {Company} */ company, /** @type {string} */ query) {
  const haystack = [company.name, company.ux, company.transformation, company.model, company.loyalty, company.partnerships].join(" ").toLowerCase();
  return haystack.includes(query);
}

/** Companies shown in the cases tab: the current domain, or all domains while searching. */
function selectCaseList() {
  const byCountry = (/** @type {Company} */ c) => state.country === "all" || c.country === state.country;
  if (state.query) {
    return DOMAINS.flatMap((domain) =>
      domain.companies.filter((c) => byCountry(c) && matchesQuery(c, state.query)).map((company) => ({ domain, company })));
  }
  const domain = currentDomain();
  return domain.companies.filter(byCountry).map((company) => ({ domain, company }));
}

/** @returns {{level:"important"|"check"|"ok",title:string,body:string,items?:string[],link?:{href:string,text:string}}[]} */
function selectQualityFindings(/** @type {Domain} */ domain) {
  const findings = [];
  const placeholders = domain.companies.filter((c) => isPlaceholderUrl(c.url));
  const duplicates = domain.companies.filter((c) => getOtherListings(domain, c).length > 0);

  if (domain.usesTemplate) {
    findings.push({ level: "important", title: "Стратегия, гэпы и потоки — шаблон",
      body: `Совпадают во всех ${TEMPLATE_DOMAIN_COUNT} шаблонных доменах; меняется только название отрасли.` });
  }
  if (domain.id === "insurtech") {
    const counts = domain.companies.reduce((acc, c) => {
      const status = VERIFICATION.results[c.name]?.[0];
      return status ? { ...acc, [status]: (acc[status] ?? 0) + 1 } : acc;
    }, /** @type {Record<string,number>} */ ({}));
    findings.push({ level: "check",
      title: `Факты проверены поиском: ${counts.confirmed ?? 0} подтверждены, ${counts.refuted ?? 0} не подтверждены`,
      body: `Ещё ${counts.partial ?? 0} — частично, ${counts.notFound ?? 0} — не найдены. Статус показан на каждой карточке.`,
      link: { href: VERIFICATION.source, text: "Полный разбор с источниками" } });
  } else {
    findings.push({ level: "check", title: "У фактов нет источников",
      body: "Цифры и названия программ лояльности в карточках не подкреплены ссылками. Перед использованием их стоит проверить." });
  }
  if (placeholders.length) {
    findings.push({ level: "important", title: `Ссылки-заглушки: ${placeholders.length}`,
      body: "Вместо сайта — ссылка на поиск Google.", items: placeholders.map((c) => c.name) });
  }
  if (duplicates.length) {
    findings.push({ level: "check", title: `Повторы в других доменах: ${duplicates.length}`,
      body: "Одна компания описана в нескольких отраслях — в бенчмарке её считают дважды.",
      items: duplicates.map((c) => `${c.name} — также в: ${uniqueDomainNames(getOtherListings(domain, c)).join(", ")}`) });
  }
  findings.push({ level: "ok", title: "Калькулятор исправлен", body: "Снижение оттока применяется к уходящим клиентам, а не ко всей базе." });
  if (!domain.usesTemplate && !placeholders.length) {
    findings.push({ level: "ok", title: "Отраслевая стратегия", body: "Инициативы, гэпы и потоки написаны под эту отрасль." });
  }
  return findings;
}

const uniqueDomainNames = (/** @type {{domain:Domain}[]} */ list) => [...new Set(list.map((x) => x.domain.name))];

/* ==========================================================================
   Views (pure functions returning HTML strings)
   ========================================================================== */
function viewDomainLinks() {
  return DOMAINS.map((d) => `
    <li><a class="domain-link" href="#${d.id}" data-domain="${d.id}" ${d.id === state.domainId ? 'aria-current="page"' : ""}>
      <span class="domain-link__icon" aria-hidden="true">${escapeHtml(d.icon)}</span>
      <span class="domain-link__name">${escapeHtml(d.name)}</span>
      ${d.usesTemplate ? '<span class="template-dot" title="Стратегия-шаблон"></span><span class="visually-hidden">(шаблон)</span>' : ""}
      <span class="domain-link__count num">${d.companies.length}</span>
    </a></li>`).join("");
}

function viewDomainHeader(/** @type {Domain} */ d) {
  const counts = /** @type {Record<CountryCode,number>} */ ({ UA: 0, RU: 0, KZ: 0, UZ: 0 });
  d.companies.forEach((c) => { counts[c.country] += 1; });
  const filters = [["all", `Все · ${d.companies.length}`], ...Object.entries(COUNTRIES).map(([code, name]) => [code, `${name} · ${counts[code]}`])];
  return `
    <div class="row g-3 align-items-start">
      <div class="col-12 col-xl-7">
        <div class="tag-list">
          <span class="tag">${escapeHtml(d.tag)}</span>
          ${d.usesTemplate ? '<span class="tag tag--warn">шаблонная стратегия</span>' : ""}
          ${d.id === "insurtech" ? '<span class="tag tag--ok">факты проверены</span>' : ""}
        </div>
        <h2 class="domain-header__title" id="domain-title">${escapeHtml(d.name)}</h2>
        <p class="domain-header__desc">${escapeHtml(d.description)}</p>
      </div>
      <div class="col-12 col-xl-5">
        <p class="challenge"><span class="eyebrow">Главный вызов</span>${escapeHtml(d.challenge)}</p>
      </div>
    </div>
    <div class="segmented mt-4" role="group" aria-label="Фильтр по стране">
      ${filters.map(([code, label]) => `<button type="button" class="segmented__btn" data-country-filter="${code}" aria-pressed="${state.country === code}">${label}</button>`).join("")}
    </div>
    <div class="country-bar" aria-hidden="true">
      ${Object.keys(COUNTRIES).map((code) => `<span class="country-bar__part" data-country="${code}" style="--share:${counts[code]}"></span>`).join("")}
    </div>`;
}

function viewTabs() {
  const findingsCount = selectQualityFindings(currentDomain()).filter((f) => f.level !== "ok").length;
  const counters = { cases: selectCaseList().length, quality: findingsCount };
  return TABS.map((t) => {
    const selected = t.id === state.tab;
    const count = counters[t.id] !== undefined ? `<span class="tabs__count num">${counters[t.id]}</span>` : "";
    return `<button type="button" role="tab" class="tabs__tab" id="tab-${t.id}" aria-controls="tabpanel"
      aria-selected="${selected}" tabindex="${selected ? 0 : -1}" data-tab="${t.id}">${t.label}${count}</button>`;
  }).join("");
}

function viewTemplateWarning(/** @type {string} */ title, /** @type {string} */ body) {
  return `<aside class="notice notice--check mb-4"><div class="notice__level">ВНИМАНИЕ</div><h3 class="notice__title">${title}</h3><p class="notice__body">${body}</p></aside>`;
}

/* ---- Strategy tab ---- */
function viewImpactEffortMatrix(/** @type {Initiative[]} */ initiatives) {
  const width = 440, height = 330, left = 82, top = 20;
  const cellW = (width - left - 10) / 3, cellH = (height - top - 40) / 3;
  const effortCol = { Low: 0, Medium: 1, High: 2 };
  const impactRow = { Critical: 0, High: 1, Medium: 2 };
  const offsets = [[0, 0], [34, 0], [-34, 0], [0, 30]];
  /** @type {Record<string,number>} */
  const occupied = {};

  let cells = "";
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      const isQuickWin = (col === 0 && row <= 1) || (col === 1 && row === 0);
      cells += `<rect class="matrix-chart__cell${isQuickWin ? " matrix-chart__cell--best" : ""}" x="${left + col * cellW}" y="${top + row * cellH}" width="${cellW - 4}" height="${cellH - 4}" rx="10"/>`;
    }
  }
  const dots = initiatives.map((item, i) => {
    const col = effortCol[item.effort], row = impactRow[item.impact], key = `${col}-${row}`;
    occupied[key] = (occupied[key] ?? 0) + 1;
    const [dx, dy] = offsets[(occupied[key] - 1) % offsets.length];
    const cx = left + col * cellW + cellW / 2 - 2 + dx, cy = top + row * cellH + cellH / 2 - 2 + dy;
    return `<g><circle class="matrix-chart__dot${item.impact === "Critical" ? " matrix-chart__dot--critical" : ""}" cx="${cx}" cy="${cy}" r="15"><title>${escapeHtml(item.title)}</title></circle><text class="matrix-chart__num" x="${cx}" y="${cy + 4}" text-anchor="middle">${i + 1}</text></g>`;
  }).join("");
  const midY = top + (height - top - 40) / 2;
  const axes = ["низкие", "средние", "высокие"].map((t, i) => `<text class="matrix-chart__axis" x="${left + cellW * (i + .5)}" y="${height - 12}" text-anchor="middle">${t}</text>`).join("")
    + ["критич.", "высокий", "средний"].map((t, i) => `<text class="matrix-chart__axis" x="${left - 8}" y="${top + i * cellH + cellH / 2 + 4}" text-anchor="end">${t}</text>`).join("")
    + `<text class="matrix-chart__label" x="${left + (width - left) / 2}" y="${height}" text-anchor="middle">затраты →</text>`
    + `<text class="matrix-chart__label" x="14" y="${midY}" transform="rotate(-90 14 ${midY})" text-anchor="middle">эффект →</text>`
    + `<text class="matrix-chart__label" x="${left + 8}" y="${top + 16}">быстрые победы</text>`;
  return `<svg class="matrix-chart" viewBox="0 0 ${width} ${height + 6}" role="img" aria-labelledby="matrix-title">${cells}${axes}${dots}</svg>`;
}

function viewInitiative(/** @type {Domain} */ d, /** @type {Initiative} */ item, /** @type {number} */ i) {
  const key = `${d.id}_${i}`, done = Boolean(checklist[key]), critical = item.impact === "Critical";
  return `<li class="initiative${done ? " initiative--done" : ""}">
    <input type="checkbox" class="checkbox" id="chk-${key}" data-check="${key}" ${done ? "checked" : ""}>
    <span class="initiative__num${critical ? " initiative__num--critical" : ""}" aria-hidden="true">${i + 1}</span>
    <div>
      <label class="initiative__title" for="chk-${key}">${escapeHtml(item.title)}</label>
      <p class="initiative__desc">${escapeHtml(item.description)}</p>
      <div class="tag-list">
        <span class="tag tag--neutral">${escapeHtml(item.category)}</span>
        <span class="tag${critical ? " tag--danger" : ""}">эффект: ${IMPACT_LABEL[item.impact]}</span>
        <span class="tag tag--neutral">затраты: ${EFFORT_LABEL[item.effort]}</span>
      </div>
    </div>
  </li>`;
}

const CALCULATOR_FIELDS = [
  { id: "base", label: "Клиентская база", min: 10000, max: 2000000, step: 10000, value: 250000, format: (v) => formatNumber(v) },
  { id: "revenue", label: "Выручка с клиента в год", min: 20, max: 1000, step: 10, value: 120, format: (v) => `$${v}` },
  { id: "churn", label: "Годовой отток", min: 5, max: 60, step: 1, value: 25, format: (v) => `${v}%` },
  { id: "reduction", label: "Снижение оттока", min: 5, max: 50, step: 5, value: 20, format: (v) => `−${v}%` },
];

function viewCalculator() {
  const fields = CALCULATOR_FIELDS.map((f) => `
    <div class="col-12 col-md-6 col-xl-3 field">
      <div class="field__head"><label for="calc-${f.id}">${f.label}</label><output class="field__value" id="calc-${f.id}-out" for="calc-${f.id}"></output></div>
      <input type="range" id="calc-${f.id}" data-calc min="${f.min}" max="${f.max}" step="${f.step}" value="${f.value}">
    </div>`).join("");
  return `<section class="panel mt-4" aria-labelledby="calc-title">
    <h3 class="panel__title" id="calc-title">Сколько выручки сохраняет снижение оттока</h3>
    <p class="panel__lead">Пример расчёта. В исходной версии снижение оттока умножалось на всю базу клиентов, а не на тех, кто уходит, — здесь это исправлено.</p>
    <div class="row g-4">${fields}</div>
    <div class="row g-3 mt-2">
      <div class="col-12 col-md-7"><div class="result" aria-live="polite"><div class="result__note">Сохранённая выручка в год</div><div class="result__value num" id="calc-result"></div><div class="result__note" id="calc-retained"></div></div></div>
      <div class="col-12 col-md-5"><div class="panel panel--flat"><div class="text-muted">Исходная формула давала</div><div class="old-value num" id="calc-old"></div><p class="text-muted mt-2">база × выручка × % снижения — завышение примерно в <span id="calc-ratio"></span> раза.</p></div></div>
    </div>
  </section>`;
}

/** Retained revenue = clients who would churn × relative reduction × revenue per client. */
function calculateRetention({ base, revenue, churn, reduction }) {
  const churnedClients = base * churn / 100;
  const retainedClients = churnedClients * reduction / 100;
  const retainedRevenue = retainedClients * revenue;
  const legacyEstimate = base * revenue * reduction / 100;
  return { churnedClients, retainedClients, retainedRevenue, legacyEstimate };
}

function updateCalculator() {
  const values = Object.fromEntries(CALCULATOR_FIELDS.map((f) => {
    const input = /** @type {HTMLInputElement} */ (byId(`calc-${f.id}`));
    byId(`calc-${f.id}-out`).textContent = f.format(Number(input.value));
    return [f.id, Number(input.value)];
  }));
  const r = calculateRetention(/** @type {any} */ (values));
  byId("calc-result").textContent = `+$${formatNumber(r.retainedRevenue)}`;
  byId("calc-retained").textContent = `удержано ${formatNumber(r.retainedClients)} клиентов из ${formatNumber(r.churnedClients)}, которые ушли бы за год`;
  byId("calc-old").textContent = `+$${formatNumber(r.legacyEstimate)}`;
  byId("calc-ratio").textContent = (r.legacyEstimate / r.retainedRevenue).toLocaleString("ru-RU", { maximumFractionDigits: 1 });
}

function viewStrategy(/** @type {Domain} */ d) {
  const done = d.initiatives.filter((_, i) => checklist[`${d.id}_${i}`]).length;
  const percent = Math.round(done / d.initiatives.length * 100);
  return (d.usesTemplate ? viewTemplateWarning(`Эта стратегия — шаблон, общий для ${TEMPLATE_DOMAIN_COUNT} доменов`, "В исходных данных пять инициатив, гэпы и потоки одинаковы для всех шаблонных отраслей; меняется только название. Используйте их как отправную точку, а не как вывод по отрасли.") : "") + `
  <div class="row g-4">
    <section class="col-12 col-lg-5" aria-labelledby="matrix-title"><div class="panel">
      <h3 class="panel__title" id="matrix-title">Эффект × затраты</h3>
      <p class="panel__lead">Где начать: синяя зона — высокий эффект при умеренных затратах.</p>
      ${viewImpactEffortMatrix(d.initiatives)}
    </div></section>
    <section class="col-12 col-lg-7" aria-labelledby="todo-title"><div class="panel">
      <div class="d-flex justify-content-between align-items-end gap-3 mb-2">
        <div><h3 class="panel__title" id="todo-title">Что делать</h3><p class="panel__lead mb-0">Отмечайте выполненные инициативы — прогресс сохраняется в этом браузере.</p></div>
        <div class="progress-count num" aria-live="polite">${done}/${d.initiatives.length}</div>
      </div>
      <div class="progress mb-3" role="progressbar" aria-label="Выполнено инициатив" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><div class="progress__bar" style="--value:${percent}%"></div></div>
      <ol class="checklist">${d.initiatives.map((item, i) => viewInitiative(d, item, i)).join("")}</ol>
    </div></section>
  </div>
  ${viewCalculator()}`;
}

/* ---- Cases tab ---- */
function viewCompanyCard(/** @type {Domain} */ domain, /** @type {Company} */ company, /** @type {boolean} */ showDomain) {
  const tags = [];
  const verification = getVerification(domain, company);
  const others = getOtherListings(domain, company);
  if (showDomain) tags.push(`<span class="tag">${escapeHtml(domain.name)}</span>`);
  if (isPlaceholderUrl(company.url)) tags.push('<span class="tag tag--danger">ссылка-заглушка</span>');
  if (verification) tags.push(`<span class="tag tag--${VERIFICATION_TAG[verification[0]]}">${VERIFICATION_LABEL[verification[0]]}</span>`);
  if (others.length) tags.push(`<span class="tag tag--neutral">ещё в: ${escapeHtml(uniqueDomainNames(others).join(", "))}</span>`);
  const site = isPlaceholderUrl(company.url) ? "сайт не указан" : getHost(company.url);
  return `<li class="col-12 col-md-6 col-xxl-4">
    <article class="company-card">
      <div class="company-card__head">
        <div>
          <h3 class="company-card__name">
            <button type="button" class="company-card__open" data-company="${domain.id}::${escapeHtml(company.name)}" aria-haspopup="dialog">${escapeHtml(company.name)}</button>
          </h3>
          <p class="company-card__meta">${COUNTRIES[company.country]} · ${escapeHtml(site)}</p>
        </div>
        <span class="country-badge" data-country="${company.country}" aria-hidden="true">${company.country}</span>
      </div>
      <p class="company-card__text">${escapeHtml(company.transformation)}</p>
      <dl class="company-card__facts">
        <div><dt>Модель:</dt> <dd>${escapeHtml(company.model)}</dd></div>
        <div><dt>Лояльность:</dt> <dd>${escapeHtml(company.loyalty)}</dd></div>
      </dl>
      ${tags.length ? `<div class="tag-list">${tags.join("")}</div>` : ""}
    </article>
  </li>`;
}

function viewCases() {
  const list = selectCaseList();
  const summary = state.query
    ? `<p class="text-muted mb-3">Поиск «${escapeHtml(state.query)}» по всем ${DOMAINS.length} доменам: найдено <strong class="num">${list.length}</strong>.</p>` : "";
  if (!list.length) return `${summary}<p class="empty-state">Ничего не найдено. Измените запрос или страну.</p>`;
  return `${summary}<ul class="row g-3 list-unstyled">${list.map(({ domain, company }) => viewCompanyCard(domain, company, Boolean(state.query))).join("")}</ul>`;
}

/* ---- Flows tab ---- */
function wrapText(/** @type {string} */ text, /** @type {number} */ maxChars) {
  return text.split(" ").reduce((lines, word) => {
    const last = lines[lines.length - 1] ?? "";
    return (`${last} ${word}`).trim().length > maxChars ? [...lines, word] : [...lines.slice(0, -1), `${last} ${word}`.trim()];
  }, /** @type {string[]} */ ([]));
}

function viewFlowNode(/** @type {Actor} */ actor, x, y, w, h, isCore = false) {
  const lines = wrapText(actor.detail, 23).slice(0, 3);
  const cx = x + w / 2;
  return `<g class="flow-chart__node-group${isCore ? " flow-chart__node-group--core" : ""}">
    <rect class="flow-chart__node${isCore ? " flow-chart__node--core" : ""}" x="${x}" y="${y}" width="${w}" height="${h}" rx="16"/>
    <text class="flow-chart__role" x="${cx}" y="${y + 26}" text-anchor="middle">${escapeHtml(actor.role.toUpperCase())}</text>
    <text class="flow-chart__name" x="${cx}" y="${y + 48}" text-anchor="middle">${escapeHtml(actor.name)}</text>
    ${lines.map((line, i) => `<text class="flow-chart__detail" x="${cx}" y="${y + 70 + i * 16}" text-anchor="middle">${escapeHtml(line)}</text>`).join("")}
  </g>`;
}

function viewValueExchange(/** @type {Domain} */ d) {
  const [client, core, partner, infra] = d.actors;
  const edge = (path, money = false, both = false) =>
    `<path class="flow-chart__edge${money ? " flow-chart__edge--money" : ""}" d="${path}" marker-end="url(#${money ? "arrow-money" : "arrow"})"${both ? ' marker-start="url(#arrow)"' : ""}/>`;
  const label = (x, y, text, anchor = "middle") => `<text class="flow-chart__edge-label" x="${x}" y="${y}" text-anchor="${anchor}">${text}</text>`;
  return `<svg class="flow-chart" viewBox="0 0 820 356" role="img" aria-label="Обмен ценностью: ${escapeHtml(d.name)}">
    <defs>
      <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="flow-chart__arrow" d="M0 0L10 5L0 10z"/></marker>
      <marker id="arrow-money" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="flow-chart__arrow flow-chart__arrow--money" d="M0 0L10 5L0 10z"/></marker>
    </defs>
    ${edge("M200 95H312", true)}${edge("M320 140H208")}${edge("M500 95H612", true)}${edge("M620 140H508")}${edge("M410 246V198", false, true)}
    ${label(260, 85, "деньги, данные")}${label(260, 160, "кешбэк, ценность")}${label(560, 85, "заказ, трафик")}${label(560, 160, "комиссия")}${label(420, 226, "инфраструктура, данные", "start")}
    ${viewFlowNode(client, 20, 60, 180, 110)}${viewFlowNode(core, 320, 40, 180, 150, true)}${viewFlowNode(partner, 620, 60, 180, 110)}${viewFlowNode(infra, 320, 250, 180, 96)}
  </svg>`;
}

function viewSwimlanes(/** @type {Domain} */ d) {
  const roles = [["client", "Клиент", "пользователь"], ["platform", "Платформа", "ядро бизнеса"], ["partner", "Партнёр", "внешний шлюз"]];
  const head = `<div class="swimlanes__head" role="columnheader">Роль</div>` +
    d.journey.map((s, i) => `<div class="swimlanes__head" role="columnheader"><span class="swimlanes__step-num">${i + 1}</span>${escapeHtml(s.step)}</div>`).join("");
  const rows = roles.map(([key, name, hint]) =>
    `<div class="swimlanes__role" role="rowheader">${name}<small>${hint}</small></div>` +
    d.journey.map((s) => `<div class="swimlanes__cell${key === "platform" ? " swimlanes__cell--core" : ""}" role="cell"><span>${escapeHtml(s[key])}</span></div>`).join("")).join("");
  return `<div class="swimlanes" role="table" aria-label="Путь клиента по ролям" style="--steps:${d.journey.length}">${head}${rows}</div>`;
}

function viewFlows(/** @type {Domain} */ d) {
  return (d.usesTemplate ? viewTemplateWarning("Потоки этого домена — шаблон", `Участники и шаги одинаковы во всех ${TEMPLATE_DOMAIN_COUNT} шаблонных доменах. Для решений нужен отраслевой поток.`) : "") + `
  <section class="panel" aria-labelledby="vx-title"><h3 class="panel__title" id="vx-title">Обмен ценностью</h3>
    <p class="panel__lead">Кто что даёт и получает. Синие стрелки — деньги и спрос, серые — обратная ценность.</p>
    <div class="scroll-x">${viewValueExchange(d)}</div></section>
  <section class="panel mt-4" aria-labelledby="lanes-title"><h3 class="panel__title" id="lanes-title">Путь клиента по ролям</h3>
    <p class="panel__lead">Шаги основного сценария и то, что в каждом делает каждая сторона.</p>
    <div class="scroll-x">${viewSwimlanes(d)}</div></section>`;
}

/* ---- Matrix tab ---- */
function viewMatrix(/** @type {Domain} */ d) {
  const rows = d.gaps.map((g) => `<tr>
    <th scope="row">${escapeHtml(g.gap)}</th>
    <td><span class="tag tag--${GAP_TAG[g.level]}">${escapeHtml(g.level)}</span></td>
    <td class="text-muted">${escapeHtml(g.risk)}</td><td>${escapeHtml(g.recommendation)}</td><td class="num">${escapeHtml(g.kpi)}</td></tr>`).join("");
  return `<section class="panel" aria-labelledby="gaps-title"><h3 class="panel__title" id="gaps-title">Гэпы, риски и KPI</h3>
    <p class="panel__lead">Типичные точки отказа при трансформации и как измерить, что их закрыли.</p>
    <div class="scroll-x"><table class="data-table"><caption class="visually-hidden">Гэпы, риски, рекомендации и KPI</caption>
      <thead><tr><th scope="col">Гэп</th><th scope="col">Уровень</th><th scope="col">Риск</th><th scope="col">Рекомендация</th><th scope="col">KPI</th></tr></thead>
      <tbody>${rows}</tbody></table></div></section>`;
}

/* ---- Quality tab ---- */
function viewQuality(/** @type {Domain} */ d) {
  const levelLabel = { important: "ВАЖНО", check: "УТОЧНИТЬ", ok: "ОК" };
  const cards = selectQualityFindings(d).map((f) => `<li class="col-12 col-md-6"><article class="notice notice--${f.level}">
    <div class="notice__level">${levelLabel[f.level]}</div><h3 class="notice__title">${escapeHtml(f.title)}</h3><p class="notice__body">${escapeHtml(f.body)}</p>
    ${f.items ? `<ul>${f.items.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>` : ""}
    ${f.link ? `<p class="mt-2"><a href="${escapeHtml(f.link.href)}" target="_blank" rel="noopener">${f.link.text} ↗</a></p>` : ""}
  </article></li>`).join("");
  return `<p class="text-muted mb-3">Сверка данных этого домена. По всему атласу: ${TEMPLATE_DOMAIN_COUNT} шаблонных доменов, ${PLACEHOLDER_COUNT} ссылок-заглушек, ${DUPLICATE_SITE_COUNT} сайтов повторяются в разных доменах.</p><ul class="row g-3 list-unstyled">${cards}</ul>`;
}

const TAB_VIEWS = { strategy: viewStrategy, cases: viewCases, flows: viewFlows, matrix: viewMatrix, quality: viewQuality };

/* ---- Company dialog ---- */
function viewCompanyDialog(/** @type {Domain} */ domain, /** @type {Company} */ company) {
  const verification = getVerification(domain, company);
  const others = getOtherListings(domain, company);
  const site = isPlaceholderUrl(company.url)
    ? '<span class="tag tag--danger">ссылка-заглушка на поиск Google</span>'
    : `<a href="${escapeHtml(company.url)}" target="_blank" rel="noopener">${escapeHtml(getHost(company.url))} ↗</a>`;
  const sections = [["UX/CX сайта и цифровой вход", company.ux], ["Бизнес-трансформация", company.transformation], ["Бизнес-модель и монетизация", company.model], ["Лояльность и удержание", company.loyalty], ["Партнёрства и кампании", company.partnerships]];
  return `<header class="dialog__head">
      <span class="country-badge country-badge--lg" data-country="${company.country}" aria-hidden="true">${company.country}</span>
      <div><h2 class="dialog__title" id="dialog-title">${escapeHtml(company.name)}</h2><p class="dialog__meta">${COUNTRIES[company.country]} · ${escapeHtml(domain.name)} · ${site}</p></div>
      <button type="button" class="dialog__close" data-close-dialog aria-label="Закрыть">✕</button>
    </header>
    <div class="dialog__body">
      ${verification ? `<p class="verification verification--${verification[0]}"><strong>Проверка источниками: ${VERIFICATION_LABEL[verification[0]]}.</strong> ${escapeHtml(verification[1])} <a href="${escapeHtml(VERIFICATION.source)}" target="_blank" rel="noopener">Разбор ↗</a></p>` : ""}
      ${sections.map(([title, text]) => `<section class="dialog__section"><h3 class="eyebrow">${title}</h3><p>${escapeHtml(text)}</p></section>`).join("")}
      <section class="dialog__section"><h3 class="eyebrow">Поток ценности</h3><ol class="value-chain">${company.flow.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ol></section>
      ${others.length ? `<section class="dialog__section"><h3 class="eyebrow">Повтор в данных</h3><p>Компания есть также в: ${escapeHtml(others.map((x) => `${x.domain.name} («${x.company.name}»)`).join(", "))}.</p></section>` : ""}
    </div>`;
}

/* ==========================================================================
   Rendering
   ========================================================================== */
const dom = {
  navList: byId("domain-nav"),
  navStrip: byId("domain-strip"),
  header: byId("domain-header"),
  tabs: byId("tabs"),
  panel: byId("tabpanel"),
  status: byId("status"),
  dialog: /** @type {HTMLDialogElement} */ (byId("company-dialog")),
  search: /** @type {HTMLInputElement} */ (byId("search")),
  searchClear: byId("search-clear"),
};

function renderStats() {
  byId("stat-companies").textContent = String(TOTAL_COMPANIES);
  byId("stat-domains").textContent = String(DOMAINS.length);
  byId("stat-template").textContent = `${TEMPLATE_DOMAIN_COUNT} из ${DOMAINS.length}`;
  byId("stat-placeholders").textContent = String(PLACEHOLDER_COUNT);
}

/** Re-renders only the regions whose inputs changed. @param {AppState|null} previous */
function render(previous) {
  const domain = currentDomain();
  const domainChanged = !previous || previous.domainId !== state.domainId;
  if (domainChanged) {
    const links = viewDomainLinks();
    dom.navList.innerHTML = links;
    dom.navStrip.innerHTML = links;
    document.title = `${domain.name} — Атлас трансформаций`;
  }
  if (domainChanged || previous.country !== state.country) dom.header.innerHTML = viewDomainHeader(domain);
  dom.tabs.innerHTML = viewTabs();
  dom.panel.setAttribute("aria-labelledby", `tab-${state.tab}`);
  dom.panel.innerHTML = TAB_VIEWS[state.tab](domain);
  if (state.tab === "strategy") updateCalculator();
  if (state.query) dom.status.textContent = `Найдено компаний: ${selectCaseList().length}`;
}

/* ==========================================================================
   Events (delegated, bound once)
   ========================================================================== */
let dialogOpener = /** @type {HTMLElement|null} */ (null);

function openCompanyDialog(/** @type {string} */ key, /** @type {HTMLElement} */ opener) {
  const [domainId, name] = key.split("::");
  const domain = findDomain(domainId);
  const company = domain.companies.find((c) => escapeHtml(c.name) === name);
  if (!company) return;
  dialogOpener = opener;
  dom.dialog.innerHTML = viewCompanyDialog(domain, company);
  dom.dialog.showModal();
}

function handleDocumentClick(/** @type {MouseEvent} */ event) {
  const target = /** @type {HTMLElement} */ (event.target);
  const domainLink = target.closest("[data-domain]");
  if (domainLink) {
    event.preventDefault();
    setState({ domainId: domainLink.getAttribute("data-domain") ?? DEFAULT_DOMAIN_ID, country: "all" });
    if (window.matchMedia("(max-width: 991.98px)").matches) dom.header.scrollIntoView({ behavior: "smooth" });
    return;
  }
  const countryBtn = target.closest("[data-country-filter]");
  if (countryBtn) { setState({ country: /** @type {any} */ (countryBtn.getAttribute("data-country-filter")), tab: "cases" }); return; }
  const tabBtn = target.closest("[data-tab]");
  if (tabBtn) { setState({ tab: /** @type {TabId} */ (tabBtn.getAttribute("data-tab")) }); byId(`tab-${state.tab}`).focus(); return; }
  const card = target.closest("[data-company]");
  if (card) { openCompanyDialog(card.getAttribute("data-company") ?? "", /** @type {HTMLElement} */ (card)); return; }
  if (target.closest("[data-close-dialog]")) dom.dialog.close();
}

/** Arrow-key navigation between tabs (WAI-ARIA tabs pattern). */
function handleTabKeydown(/** @type {KeyboardEvent} */ event) {
  const index = TABS.findIndex((t) => t.id === state.tab);
  const moves = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: TABS.length - 1 };
  if (!(event.key in moves)) return;
  event.preventDefault();
  const next = TABS[(moves[event.key] + TABS.length) % TABS.length];
  setState({ tab: next.id });
  byId(`tab-${next.id}`).focus();
}

function handleChecklistChange(/** @type {Event} */ event) {
  const input = /** @type {HTMLInputElement} */ (event.target);
  if (input.matches("[data-check]")) {
    checklist = { ...checklist, [input.dataset.check ?? ""]: input.checked };
    storage.write(STORAGE_KEY, checklist);
    const focusId = input.id;
    render(state);
    byId(focusId)?.focus();
  }
}

const applySearch = debounce((/** @type {string} */ value) => {
  const query = value.trim().toLowerCase();
  dom.searchClear.hidden = !query;
  setState(query ? { query, tab: "cases" } : { query });
  if (!query) dom.status.textContent = "";
}, SEARCH_DEBOUNCE_MS);

async function copyChecklist(/** @type {HTMLButtonElement} */ button) {
  const domain = currentDomain();
  const text = `# Чеклист трансформации: ${domain.name}\n\n` + domain.initiatives
    .map((item, i) => `- [${checklist[`${domain.id}_${i}`] ? "x" : " "}] ${item.title} (${item.category})\n  ${item.description}`).join("\n") + "\n";
  const original = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Скопировано";
  } catch (error) {
    console.warn("Clipboard unavailable:", error);
    button.textContent = "Не удалось скопировать";
  }
  setTimeout(() => { button.textContent = original; }, 1800);
}

function bindEvents() {
  document.addEventListener("click", handleDocumentClick);
  byId("search-form").addEventListener("submit", (e) => e.preventDefault());
  dom.tabs.addEventListener("keydown", handleTabKeydown);
  dom.panel.addEventListener("change", handleChecklistChange);
  dom.panel.addEventListener("input", (e) => { if (/** @type {HTMLElement} */ (e.target).matches("[data-calc]")) updateCalculator(); });
  dom.search.addEventListener("input", () => applySearch(dom.search.value));
  dom.searchClear.addEventListener("click", () => { dom.search.value = ""; applySearch(""); dom.search.focus(); });
  byId("copy-checklist").addEventListener("click", (e) => copyChecklist(/** @type {HTMLButtonElement} */ (e.currentTarget)));
  dom.dialog.addEventListener("click", (e) => { if (e.target === dom.dialog) dom.dialog.close(); });
  dom.dialog.addEventListener("close", () => dialogOpener?.focus());
  window.addEventListener("hashchange", () => { const id = readDomainFromHash(); if (id && id !== state.domainId) setState({ domainId: id, country: "all" }); });
}

/* ==========================================================================
   Init
   ========================================================================== */
renderStats();
render(null);
bindEvents();
