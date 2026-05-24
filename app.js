const MODEL = 'claude-sonnet-4-6';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const SF_API_VERSION = '60.0';
const MAX_API = 40;
const MAX_LABEL = 40;
const MAX_RULE_NAME = 40;

const STANDARD_OBJECTS = ['Account','Contact','Lead','Opportunity','Quote','Case','Campaign','Order','Product2','Asset','Contract','Task','Event'];

const STANDARD_VALUE_SET_MAP = {
  'Lead.Status':'LeadStatus','Lead.Industry':'Industry','Lead.LeadSource':'LeadSource','Lead.Rating':'Rating','Lead.Salutation':'Salutation',
  'Account.Industry':'Industry','Account.Type':'AccountType','Account.AccountSource':'AccountSource','Account.Rating':'Rating',
  'Contact.Salutation':'Salutation','Contact.LeadSource':'LeadSource',
  'Opportunity.StageName':'OpportunityStage','Opportunity.LeadSource':'LeadSource','Opportunity.Type':'OpportunityType','Opportunity.ForecastCategoryName':'ForecastCategory',
  'Case.Status':'CaseStatus','Case.Origin':'CaseOrigin','Case.Priority':'CasePriority','Case.Reason':'CaseReason','Case.Type':'CaseType',
  'Quote.Status':'QuoteStatus','Order.Status':'OrderStatus','Order.Type':'OrderType'
};

const OBJECT_STAGE_FIELDS = {
  'Lead':'Status','Opportunity':'StageName','Case':'Status','Order':'Status','Quote':'Status'
};

// === State ===
const state = {
  uploads: [],
  pipelines: [],
  fields: [],
  globalPicklists: [],
  lastRules: [],
  lastTarget: null,
  chatHistory: [],
  ids: { upload: 0, pipeline: 0, stage: 0, field: 0, gvs: 0 }
};
const nextId = (k) => ++state.ids[k];

let lastPackageBlob = null;
let lastPackageName = 'cremanski-superbuilder.zip';

// === DOM ===
const apiKeyInput = document.getElementById('apiKey');
const fileInput = document.getElementById('fileInput');
const chooseFileBtn = document.getElementById('chooseFileBtn');
const dropZone = document.getElementById('dropZone');
const uploadsList = document.getElementById('uploadsList');
const analyzeBtn = document.getElementById('analyzeBtn');
const analyzeStatus = document.getElementById('analyzeStatus');
const reviewSection = document.getElementById('reviewSection');
const globalWarnings = document.getElementById('globalWarnings');
const pipelinesSection = document.getElementById('pipelinesSection');
const pipelinesContainer = document.getElementById('pipelinesContainer');
const fieldsContainer = document.getElementById('fieldsContainer');
const globalPicklistsSection = document.getElementById('globalPicklistsSection');
const globalPicklistsContainer = document.getElementById('globalPicklistsContainer');
const objectTypeSelect = document.getElementById('objectType');
const customObjectWrap = document.getElementById('customObjectWrap');
const customObjectNameInput = document.getElementById('customObjectName');
const customObjectExtras = document.getElementById('customObjectExtras');
const customObjectCreateOptions = document.getElementById('customObjectCreateOptions');
const customObjectLabelInput = document.getElementById('customObjectLabel');
const customObjectPluralInput = document.getElementById('customObjectPlural');
const nameFieldTypeSelect = document.getElementById('nameFieldType');
const autoNumberFormatInput = document.getElementById('autoNumberFormat');
const generateRulesBtn = document.getElementById('generateRulesBtn');
const generatePackageBtn = document.getElementById('generatePackageBtn');
const generateStatus = document.getElementById('generateStatus');
const rulesEditorSection = document.getElementById('rulesEditorSection');
const rulesContainer = document.getElementById('rulesContainer');
const chatSection = document.getElementById('chatSection');
const chatMessages = document.getElementById('chatMessages');
const chatInput = document.getElementById('chatInput');
const chatSendBtn = document.getElementById('chatSendBtn');
const chatStatus = document.getElementById('chatStatus');

apiKeyInput.value = localStorage.getItem('anthropic_api_key') || '';
apiKeyInput.addEventListener('input', () => localStorage.setItem('anthropic_api_key', apiKeyInput.value));

// === Helpers ===
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function escapeXml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
}
function parseValueLines(s) {
  return (s || '').split('\n').map(v => v.trim()).filter(Boolean);
}
function toApiName(label) {
  return (label || '').replace(/\([^)]*\)/g, '').replace(/[^a-zA-Z0-9 ]/g, '').trim().replace(/\s+/g, '_') + '__c';
}
function abbreviateRecordType(name) {
  if (!name) return '';
  const parts = name.split(/[_\s-]+/).filter(Boolean);
  if (parts.length > 1) return parts.map(p => p[0]).join('').toUpperCase();
  return name.slice(0, 3).toUpperCase();
}
function isCustomApiName(s) {
  return /^[A-Za-z0-9_]+__c$/i.test(s || '');
}
function truncateApiName(rawName, taken) {
  let name = (rawName || '').trim();
  if (!name) return name;
  if (name.length <= MAX_API && (!taken || !taken.has(name.toLowerCase()))) return name;
  const hasC = /__c$/i.test(name);
  const base = hasC ? name.slice(0, -3) : name;
  const suffix = hasC ? '__c' : '';
  let trunc = base.slice(0, MAX_API - suffix.length) + suffix;
  if (!taken || !taken.has(trunc.toLowerCase())) return trunc;
  for (let i = 2; i < 1000; i++) {
    const sn = '_' + i;
    const slice = MAX_API - suffix.length - sn.length;
    const cand = base.slice(0, slice) + sn + suffix;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  return trunc;
}
function truncateLabel(label) {
  const l = (label || '').trim();
  return l.length > MAX_LABEL ? l.slice(0, MAX_LABEL).trim() : l;
}
function truncateRuleName(name, taken) {
  let n = (name || '').replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (n.length <= MAX_RULE_NAME && (!taken || !taken.has(n.toLowerCase()))) return n;
  let trunc = n.slice(0, MAX_RULE_NAME).replace(/_+$/, '');
  if (!taken || !taken.has(trunc.toLowerCase())) return trunc;
  for (let i = 2; i < 1000; i++) {
    const sn = '_' + i;
    const cand = n.slice(0, MAX_RULE_NAME - sn.length).replace(/_+$/, '') + sn;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  return trunc;
}

// === Claude ===
async function callClaude(messages, maxTokens = 8192, system = null) {
  const apiKey = apiKeyInput.value.trim();
  if (!apiKey) throw new Error('Anthropic API key is missing.');
  const body = { model: MODEL, max_tokens: maxTokens, messages };
  if (system) body.system = system;
  const r = await fetch(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify(body)
  });
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw new Error(err.error?.message || `HTTP ${r.status}`);
  }
  const data = await r.json();
  return data.content[0].text;
}
function parseJsonFromText(text) {
  return JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim());
}

// === Object type UI ===
objectTypeSelect.addEventListener('change', () => applyObjectTypeUI(objectTypeSelect.value));
document.querySelectorAll('input[name="objectExists"]').forEach(r => r.addEventListener('change', refreshCustomObjectExistsUI));

function applyObjectTypeUI(value) {
  const isCustom = value === 'CustomObject';
  customObjectWrap.classList.toggle('hidden', !isCustom);
  customObjectExtras.classList.toggle('hidden', !isCustom);
  refreshCustomObjectExistsUI();
}
function refreshCustomObjectExistsUI() {
  const create = document.querySelector('input[name="objectExists"]:checked')?.value === 'create';
  customObjectCreateOptions.classList.toggle('hidden', !create);
}

// === Upload handling ===
chooseFileBtn.addEventListener('click', (e) => { e.stopPropagation(); fileInput.click(); });
dropZone.addEventListener('click', (e) => { if (e.target.closest('#chooseFileBtn')) return; fileInput.click(); });
fileInput.addEventListener('change', (e) => {
  addFiles(Array.from(e.target.files || []));
  fileInput.value = '';
});
dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('bg-amber-50/30', 'border-[#C9A227]'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('bg-amber-50/30', 'border-[#C9A227]'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('bg-amber-50/30', 'border-[#C9A227]');
  if (e.dataTransfer.files?.length) addFiles(Array.from(e.dataTransfer.files));
});
document.addEventListener('paste', (e) => {
  if (!e.clipboardData) return;
  const images = [];
  for (const item of e.clipboardData.items) {
    if (item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) images.push(file);
    }
  }
  if (images.length) {
    addFiles(images);
    e.preventDefault();
  }
});

async function addFiles(files) {
  for (const file of files) {
    try {
      const upload = await ingestFile(file);
      if (upload) {
        state.uploads.push(upload);
        renderUploadTile(upload);
      }
    } catch (e) {
      alert(`Could not read ${file.name}: ${e.message}`);
    }
  }
  refreshAnalyzeButton();
}

async function ingestFile(file) {
  const name = file.name || 'pasted-image';
  const id = nextId('upload');
  if (file.type.startsWith('image/')) {
    const dataUrl = await readFileAsDataURL(file);
    return {
      id, kind: 'image', filename: name,
      image: { base64: dataUrl.split(',')[1], mediaType: file.type, dataUrl },
      contextNotes: '', userType: 'auto', status: 'pending', analysisResult: null
    };
  }
  if (/\.(xlsx|xls)$/i.test(name) || file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' || file.type === 'application/vnd.ms-excel') {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const sheets = wb.SheetNames.map(n => ({ name: n, csv: XLSX.utils.sheet_to_csv(wb.Sheets[n]) })).filter(s => s.csv.trim().length > 0);
    if (!sheets.length) throw new Error('Excel has no readable content.');
    return {
      id, kind: 'excel', filename: name,
      excel: { sheets, originalTabCount: wb.SheetNames.length },
      contextNotes: '', userType: 'auto', status: 'pending', analysisResult: null
    };
  }
  if (/\.csv$/i.test(name) || file.type === 'text/csv') {
    const text = await file.text();
    const sheetName = name.replace(/\.csv$/i, '');
    return {
      id, kind: 'csv', filename: name,
      excel: { sheets: [{ name: sheetName, csv: text }], originalTabCount: 1 },
      contextNotes: '', userType: 'auto', status: 'pending', analysisResult: null
    };
  }
  alert(`Unsupported file type: ${name}`);
  return null;
}
function readFileAsDataURL(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = e => res(e.target.result);
    r.onerror = rej;
    r.readAsDataURL(file);
  });
}

function renderUploadTile(upload) {
  const tpl = document.getElementById('uploadTileTemplate');
  const node = tpl.content.firstElementChild.cloneNode(true);
  node.dataset.uploadId = upload.id;

  const preview = node.querySelector('.upload-preview');
  if (upload.kind === 'image') {
    preview.innerHTML = `<img src="${upload.image.dataUrl}" class="w-full h-full object-cover">`;
  } else {
    preview.textContent = upload.kind.toUpperCase();
  }

  node.querySelector('.upload-name').textContent = upload.filename;
  setUploadStatus(node, upload.status);

  // Type radio group (unique name per upload)
  const radios = node.querySelectorAll('.upload-type');
  radios.forEach(r => {
    r.name = `upload-type-${upload.id}`;
    r.checked = r.value === upload.userType;
    r.addEventListener('change', () => { upload.userType = r.value; });
  });

  const notes = node.querySelector('.upload-notes');
  notes.value = upload.contextNotes;
  notes.addEventListener('input', () => { upload.contextNotes = notes.value; });

  node.querySelector('.upload-remove').addEventListener('click', () => {
    state.uploads = state.uploads.filter(u => u.id !== upload.id);
    node.remove();
    refreshAnalyzeButton();
  });

  uploadsList.appendChild(node);
}
function setUploadStatus(node, status, extra = '') {
  const el = node.querySelector('.upload-status');
  const map = {
    pending: ['text-slate-500', 'Ready'],
    analyzing: ['text-[#C9A227]', 'Analyzing...'],
    done: ['text-emerald-700', 'Analyzed'],
    error: ['text-red-700', `Error: ${extra}`]
  };
  const [cls, txt] = map[status] || map.pending;
  el.className = `upload-status inline-flex items-center gap-1.5 text-xs ${cls}`;
  el.innerHTML = status === 'analyzing'
    ? `<span class="w-2 h-2 gold-bg rounded-full animate-pulse"></span>${txt}`
    : `<span class="w-2 h-2 rounded-full ${status==='done'?'bg-emerald-600':status==='error'?'bg-red-600':'bg-slate-400'}"></span>${txt}`;
}
function findTile(uploadId) {
  return uploadsList.querySelector(`[data-upload-id="${uploadId}"]`);
}
function refreshAnalyzeButton() {
  analyzeBtn.disabled = state.uploads.length === 0;
  analyzeBtn.textContent = state.uploads.some(u => u.status === 'done') ? 'Re-analyze all' : 'Analyze all';
}

// === Analyze ===
analyzeBtn.addEventListener('click', analyzeAll);

async function analyzeAll() {
  if (state.uploads.length === 0) return;
  analyzeBtn.disabled = true;
  analyzeStatus.textContent = 'Analyzing sources in parallel...';
  globalWarnings.innerHTML = '';

  // Mark all as analyzing
  state.uploads.forEach(u => { u.status = 'analyzing'; setUploadStatus(findTile(u.id), 'analyzing'); });

  const results = await Promise.allSettled(state.uploads.map(u => analyzeOne(u)));
  let successCount = 0;
  results.forEach((res, i) => {
    const u = state.uploads[i];
    if (res.status === 'fulfilled') {
      u.analysisResult = res.value;
      u.status = 'done';
      setUploadStatus(findTile(u.id), 'done');
      successCount++;
    } else {
      u.status = 'error';
      setUploadStatus(findTile(u.id), 'error', res.reason?.message || 'failed');
    }
  });

  analyzeStatus.textContent = successCount ? `${successCount}/${state.uploads.length} analyzed.` : 'No source analyzed.';
  analyzeBtn.disabled = false;
  refreshAnalyzeButton();

  if (successCount) reconcileAndRender();
}

async function analyzeOne(upload) {
  const prompt = buildExtractionPrompt(upload);
  let messages;
  if (upload.kind === 'image') {
    messages = [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: upload.image.mediaType, data: upload.image.base64 } },
      { type: 'text', text: prompt }
    ] }];
  } else {
    const tabsBlock = upload.excel.sheets.map((s, i) => `=== TAB ${i + 1}: "${s.name}" ===\n${s.csv.slice(0, 8000)}`).join('\n\n');
    messages = [{ role: 'user', content: `${prompt}\n\nWORKBOOK CONTENT:\n${tabsBlock}` }];
  }
  const text = await callClaude(messages);
  return parseJsonFromText(text);
}

function buildExtractionPrompt(upload) {
  const userType = upload.userType !== 'auto' ? upload.userType : null;
  const ctx = upload.contextNotes.trim();
  return `You analyze ONE Salesforce specification source. It can be:
- a screenshot of a PIPELINE / business process diagram (stages with required fields per stage)
- a screenshot or spreadsheet of a FIELD LIST (object manager-like spec)
- a workbook that mixes both

${userType ? `USER HINT: this source has been marked as **${userType}** by the user — trust this classification.\n\n` : ''}${ctx ? `USER CONTEXT:\n${ctx}\n\n` : ''}EXTRACT and return JSON with these keys:

1. sourceType: "pipeline" | "fieldlist" | "mixed"
2. object: "Lead" | "Opportunity" | "Account" | "Contact" | "Quote" | "Case" | "Campaign" | "Order" | "Product2" | "Asset" | "Contract" | "Task" | "Event" | "CustomObject"
3. objectApiName: e.g. "Lead" or "Implementation__c"
4. isCustomObject: bool
5. customObject (only if isCustomObject): { apiName, label, pluralLabel }
6. usedTab (Excel only): name of tab actually read (skip notes / instructions tabs); null otherwise
7. warnings: array of strings about anything ambiguous

8. pipelines: array (empty for pure fieldlist). Each:
   - recordType: a developer name like "Direct_Sales" suggested from context. May be "" if unknown.
   - stageFieldApiName: "Status" (Lead) | "StageName" (Opp) | "Status__c" (custom) | etc.
   - stages: array of { name, fields: [{ label, apiName, type, values, isStandard, description }] }
   - lostStageName: e.g. "Closed Lost" / "Disqualified"
   - lostReasonField: apiName, e.g. "Lost_Reason__c"

9. fields: array of STANDALONE fields (not part of any pipeline stage). For pure pipeline, may be empty.
   Each field: { label, apiName, type, values, isStandard, default, length, visibleLines, precision, scale, formula, formulaReturnType, formulaTreatBlanksAs, referenceTo, deleteConstraint, displayFormat, startingNumber, description, globalPicklist }

10. globalPicklists: array of { name, values } — global value sets referenced or defined in the input.

TYPE LIST: text, longtextarea, richtext, picklist, multipicklist, checkbox, number, currency, percent, date, datetime, time, email, phone, url, lookup, masterdetail, formula, autonumber

FIELD RULES:
- isStandard=true if apiName is a standard Salesforce field on the chosen object. Examples for Lead: FirstName, LastName, Company, Email, Phone, Status, Industry, LeadSource, Rating, AnnualRevenue, NumberOfEmployees, Title, Salutation, Description, Website. For Opportunity: Name, Amount, CloseDate, StageName, Probability, Type, LeadSource, Description, NextStep, AccountId, ForecastCategoryName. For Account: Name, Type, Industry, AnnualRevenue, NumberOfEmployees, Phone, Website, BillingStreet, BillingCity, Description, AccountSource, Rating. For Contact: FirstName, LastName, Email, Phone, Title, Department, AccountId, Salutation, LeadSource. For Case: Subject, Status, Origin, Priority, Reason, Type, Description, AccountId, ContactId. Otherwise apiName MUST end with __c.
- Label MAX 40 characters. API name MAX 40 characters (including __c). Shorten thoughtfully if needed.
- For picklists, list values verbatim.

GLOBAL PICKLIST DETECTION:
- If a field description / type column / annotation says "global picklist X", "global value set X", "uses GVS X", or similar — set globalPicklist: "X" on that field AND add the picklist to globalPicklists.
- Multiple fields sharing the same global picklist must reference the same name.
- If values are known for that GVS, include them; otherwise empty array (user fills in later).

NUMERIC CONSTRAINTS:
- Number fields: precision <= 10, scale = 0 (no decimals unless explicitly requested).
- Currency fields: always precision 12, scale 2 (10 integer + 2 decimal).
- Percent fields: always precision 12, scale 2.

CRITICAL — PIPELINE FIELDS PLACEMENT (READ TWICE):
- If this source is a PIPELINE / business-process / customer-journey diagram (columns = stages, with a "Data Requirements" / "Required Fields" / "Required to advance" / similar section listed under each column):
  - EVERY field shown under a stage's data requirements MUST go inside pipelines[0].stages[stageIndex].fields with full metadata (label, apiName, type, values, isStandard, default if shown).
  - These same fields MUST NOT appear in the top-level "fields" array. They are stage-required, not standalone.
  - The validation-rule generator reads pipelines[].stages[].fields. If you put stage data-requirements fields in the top-level "fields" array instead, NO validation rule will reference them — which is wrong.
- The top-level "fields" array is ONLY for sources WITHOUT a stage structure (object manager screenshots, Excel field specs, etc.) or for fields shown in an explicit separate "Other fields" / "Standalone fields" section apart from the pipeline columns.
- For a pure pipeline screenshot with only data-requirements per stage, set "fields": [] and put everything inside pipelines[0].stages[].fields.

OUTPUT: ONLY valid JSON. No markdown, no commentary.`;
}

// === Reconcile ===
function reconcileAndRender() {
  // Reset derived state
  state.pipelines = [];
  state.fields = [];
  state.globalPicklists = [];
  state.ids.pipeline = 0; state.ids.stage = 0; state.ids.field = 0; state.ids.gvs = 0;

  const fieldIndex = new Map(); // apiNameLower → field obj
  const gvsIndex = new Map();   // nameLower → gvs obj

  const objectVotes = {};
  const customObjectInfo = [];

  for (const upload of state.uploads) {
    if (!upload.analysisResult || upload.status !== 'done') continue;
    const r = upload.analysisResult;
    const obj = r.objectApiName || r.object;
    if (obj) objectVotes[obj] = (objectVotes[obj] || 0) + 1;
    if (r.isCustomObject && r.customObject) customObjectInfo.push(r.customObject);

    // Pipelines
    for (const p of (r.pipelines || [])) {
      const pipeline = {
        id: nextId('pipeline'),
        sourceUploadId: upload.id,
        sourceFilename: upload.filename,
        recordType: p.recordType || '',
        stageField: p.stageFieldApiName || OBJECT_STAGE_FIELDS[r.object] || 'StageName',
        lostStage: p.lostStageName || (r.object === 'Lead' ? 'Disqualified' : 'Closed Lost'),
        lostReasonField: p.lostReasonField || (r.object === 'Lead' ? 'Disqualified_Reason__c' : 'Lost_Reason__c'),
        stages: []
      };
      for (const s of (p.stages || [])) {
        const stage = { id: nextId('stage'), name: s.name || '', fields: [] };
        for (const f of (s.fields || [])) {
          stage.fields.push({ label: f.label || '', apiName: f.apiName || '', type: (f.type || 'text').toLowerCase() });
          mergeField(fieldIndex, f, { kind: 'pipeline', label: `Pipeline "${pipeline.recordType || pipeline.sourceFilename}" / ${s.name}` });
        }
        pipeline.stages.push(stage);
      }
      state.pipelines.push(pipeline);
      // Make sure lost reason field is in master
      if (pipeline.lostReasonField) {
        mergeField(fieldIndex, {
          label: r.object === 'Lead' ? 'Disqualified Reason' : 'Lost Reason',
          apiName: pipeline.lostReasonField,
          type: 'picklist',
          isStandard: false
        }, { kind: 'pipeline', label: `Pipeline "${pipeline.recordType || pipeline.sourceFilename}" lost reason` });
      }
    }

    // Standalone fields
    for (const f of (r.fields || [])) {
      mergeField(fieldIndex, f, { kind: 'fieldlist', label: `Field list: ${upload.filename}` });
    }

    // Global picklists
    for (const g of (r.globalPicklists || [])) {
      if (!g.name) continue;
      const key = g.name.toLowerCase();
      if (!gvsIndex.has(key)) {
        gvsIndex.set(key, { id: nextId('gvs'), name: g.name, values: Array.isArray(g.values) ? [...g.values] : [], sources: [upload.filename] });
      } else {
        const existing = gvsIndex.get(key);
        for (const v of (g.values || [])) if (!existing.values.includes(v)) existing.values.push(v);
        if (!existing.sources.includes(upload.filename)) existing.sources.push(upload.filename);
      }
    }
  }

  state.fields = Array.from(fieldIndex.values());
  state.globalPicklists = Array.from(gvsIndex.values());

  // Pick most-voted object
  if (Object.keys(objectVotes).length > 0) {
    const best = Object.entries(objectVotes).sort((a, b) => b[1] - a[1])[0][0];
    if (STANDARD_OBJECTS.includes(best)) {
      objectTypeSelect.value = best;
    } else {
      objectTypeSelect.value = 'CustomObject';
      customObjectNameInput.value = best;
      const info = customObjectInfo[0];
      if (info) {
        if (info.label && !customObjectLabelInput.value) customObjectLabelInput.value = info.label;
        if (info.pluralLabel && !customObjectPluralInput.value) customObjectPluralInput.value = info.pluralLabel;
      }
    }
    applyObjectTypeUI(objectTypeSelect.value);
  }

  // Warnings
  const allWarnings = [];
  for (const u of state.uploads) {
    if (!u.analysisResult) continue;
    for (const w of (u.analysisResult.warnings || [])) allWarnings.push(`${u.filename}: ${w}`);
    if (u.analysisResult.usedTab && u.kind === 'excel' && u.excel.sheets.length > 1) {
      allWarnings.push(`${u.filename}: used tab "${u.analysisResult.usedTab}"`);
    }
  }
  const objs = Object.keys(objectVotes);
  if (objs.length > 1) allWarnings.unshift(`Sources disagree on object: ${objs.join(', ')}. Using "${objectTypeSelect.value === 'CustomObject' ? customObjectNameInput.value : objectTypeSelect.value}".`);

  if (allWarnings.length) {
    globalWarnings.innerHTML = `<div class="bg-amber-50 border border-amber-200 rounded p-3 text-xs text-amber-900"><strong>Notes:</strong><ul class="list-disc ml-5 mt-1">${allWarnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>`;
  }

  // New analysis ⇒ any previously generated rules are stale
  state.lastRules = [];
  rulesEditorSection.classList.add('hidden');

  reviewSection.classList.remove('hidden');
  renderPipelines();
  renderFields();
  renderGlobalPicklists();
  refreshGenerateButtons();
}

function mergeField(index, raw, source) {
  if (!raw || !raw.apiName) return;
  const key = raw.apiName.toLowerCase();
  if (!index.has(key)) {
    index.set(key, {
      id: nextId('field'),
      label: raw.label || raw.apiName,
      apiName: raw.apiName,
      type: (raw.type || 'text').toLowerCase(),
      isStandard: !!raw.isStandard,
      values: Array.isArray(raw.values) ? [...raw.values] : [],
      default: raw.default ?? '',
      restricted: raw.restricted === true,
      length: raw.length || null,
      visibleLines: raw.visibleLines || null,
      precision: raw.precision || null,
      scale: raw.scale || null,
      formula: raw.formula || '',
      formulaReturnType: raw.formulaReturnType || 'Text',
      formulaTreatBlanksAs: raw.formulaTreatBlanksAs || 'BlankAsBlank',
      referenceTo: raw.referenceTo || '',
      deleteConstraint: raw.deleteConstraint || 'SetNull',
      displayFormat: raw.displayFormat || '',
      startingNumber: raw.startingNumber || 1,
      description: raw.description || '',
      globalPicklist: raw.globalPicklist || '',
      sources: [source]
    });
  } else {
    const f = index.get(key);
    if (!f.sources.find(s => s.label === source.label)) f.sources.push(source);
    // Fill missing values from later sources
    if ((!f.values || !f.values.length) && Array.isArray(raw.values) && raw.values.length) f.values = [...raw.values];
    if (!f.default && raw.default) f.default = raw.default;
    if (!f.description && raw.description) f.description = raw.description;
    if (!f.globalPicklist && raw.globalPicklist) f.globalPicklist = raw.globalPicklist;
    if (!f.referenceTo && raw.referenceTo) f.referenceTo = raw.referenceTo;
    if (!f.formula && raw.formula) f.formula = raw.formula;
  }
}

// === Render: Pipelines ===
function renderPipelines() {
  pipelinesContainer.innerHTML = '';
  for (const p of state.pipelines) renderPipelineBlock(p);
}
function renderPipelineBlock(pipeline) {
  const tpl = document.getElementById('pipelineBlockTemplate');
  const node = tpl.content.firstElementChild.cloneNode(true);
  node.dataset.pipelineId = pipeline.id;

  const isLead = objectTypeSelect.value === 'Lead';
  node.querySelector('.pipeline-source').textContent = `Source: ${pipeline.sourceFilename}`;
  const lostLabel = node.querySelector('.pipeline-lost-label');
  lostLabel.textContent = isLead ? 'Disqualified Stage Name' : 'Lost Stage Name';

  const rtInput = node.querySelector('.pipeline-rt');
  const lostInput = node.querySelector('.pipeline-lost');
  const lrInput = node.querySelector('.pipeline-lost-reason');

  rtInput.value = pipeline.recordType;
  lostInput.value = pipeline.lostStage;
  lrInput.value = pipeline.lostReasonField;

  rtInput.addEventListener('input', () => { pipeline.recordType = rtInput.value; });
  lostInput.addEventListener('input', () => { pipeline.lostStage = lostInput.value; });
  lrInput.addEventListener('input', () => { pipeline.lostReasonField = lrInput.value; });

  const stagesContainer = node.querySelector('.stages-container');
  for (const s of pipeline.stages) renderStage(stagesContainer, pipeline, s);

  node.querySelector('.add-stage-btn').addEventListener('click', () => {
    const s = { id: nextId('stage'), name: '', fields: [] };
    pipeline.stages.push(s);
    renderStage(stagesContainer, pipeline, s);
  });
  node.querySelector('.remove-pipeline').addEventListener('click', () => {
    state.pipelines = state.pipelines.filter(p => p.id !== pipeline.id);
    node.remove();
    refreshGenerateButtons();
  });

  pipelinesContainer.appendChild(node);
}
function renderStage(container, pipeline, stage) {
  const tpl = document.getElementById('stageTemplate');
  const node = tpl.content.firstElementChild.cloneNode(true);
  node.dataset.stageId = stage.id;

  const nameInput = node.querySelector('.stage-name');
  nameInput.value = stage.name;
  nameInput.addEventListener('input', () => { stage.name = nameInput.value; });

  const tbody = node.querySelector('.stage-fields-tbody');
  for (const f of stage.fields) renderStageFieldRow(tbody, stage, f);

  node.querySelector('.add-stage-field').addEventListener('click', () => {
    const f = { label: '', apiName: '', type: 'text' };
    stage.fields.push(f);
    renderStageFieldRow(tbody, stage, f);
  });
  node.querySelector('.remove-stage').addEventListener('click', () => {
    pipeline.stages = pipeline.stages.filter(s => s.id !== stage.id);
    node.remove();
  });

  container.appendChild(node);
}
function renderStageFieldRow(tbody, stage, field) {
  const tpl = document.getElementById('stageFieldRowTemplate');
  const node = tpl.content.firstElementChild.cloneNode(true);
  const labelI = node.querySelector('.sf-label');
  const apiI = node.querySelector('.sf-api');
  const typeI = node.querySelector('.sf-type');

  labelI.value = field.label || '';
  apiI.value = field.apiName || '';
  typeI.value = field.type || 'text';

  apiI.dataset.auto = field.apiName ? 'false' : 'true';
  labelI.addEventListener('input', () => {
    field.label = labelI.value;
    if (apiI.dataset.auto === 'true') {
      apiI.value = labelI.value ? toApiName(labelI.value) : '';
      field.apiName = apiI.value;
    }
  });
  apiI.addEventListener('input', () => { apiI.dataset.auto = 'false'; field.apiName = apiI.value; });
  typeI.addEventListener('change', () => { field.type = typeI.value; });
  node.querySelector('.remove-stage-field').addEventListener('click', () => {
    stage.fields = stage.fields.filter(f => f !== field);
    node.remove();
  });

  tbody.appendChild(node);
}

// === Render: Fields ===
document.getElementById('addFieldBtn').addEventListener('click', () => {
  const f = newBlankField();
  state.fields.push(f);
  renderFieldCard(f);
});
function newBlankField() {
  return {
    id: nextId('field'), label: '', apiName: '', type: 'text', isStandard: false,
    values: [], default: '', restricted: false, length: null, visibleLines: null,
    precision: null, scale: null, formula: '', formulaReturnType: 'Text', formulaTreatBlanksAs: 'BlankAsBlank',
    referenceTo: '', deleteConstraint: 'SetNull', displayFormat: '', startingNumber: 1,
    description: '', globalPicklist: '', sources: [{ kind: 'manual', label: 'Added manually' }]
  };
}
function renderFields() {
  fieldsContainer.innerHTML = '';
  for (const f of state.fields) renderFieldCard(f);
}
function renderFieldCard(field) {
  const tpl = document.getElementById('fieldCardTemplate');
  const node = tpl.content.firstElementChild.cloneNode(true);
  node.dataset.fieldId = field.id;

  const labelI = node.querySelector('.field-label');
  const apiI = node.querySelector('.field-api');
  const typeI = node.querySelector('.field-type');
  const standardI = node.querySelector('.field-standard');
  const standardHint = node.querySelector('.field-standard-hint');
  const descI = node.querySelector('.field-description');
  const labelCounter = node.querySelector('.field-label-counter');
  const apiCounter = node.querySelector('.field-api-counter');

  labelI.value = field.label;
  apiI.value = field.apiName;
  typeI.value = field.type;
  standardI.checked = field.isStandard;
  descI.value = field.description;
  standardHint.classList.toggle('hidden', !field.isStandard);
  setCounter(labelCounter, labelI.value.length, MAX_LABEL);
  setCounter(apiCounter, apiI.value.length, MAX_API);

  apiI.dataset.auto = field.apiName ? 'false' : 'true';
  labelI.addEventListener('input', () => {
    field.label = labelI.value;
    setCounter(labelCounter, labelI.value.length, MAX_LABEL);
    if (apiI.dataset.auto === 'true') {
      apiI.value = labelI.value ? toApiName(labelI.value) : '';
      field.apiName = apiI.value;
      setCounter(apiCounter, apiI.value.length, MAX_API);
    }
  });
  apiI.addEventListener('input', () => {
    apiI.dataset.auto = 'false';
    field.apiName = apiI.value;
    setCounter(apiCounter, apiI.value.length, MAX_API);
  });
  typeI.addEventListener('change', () => {
    field.type = typeI.value;
    applyFieldConfig(node, field);
  });
  standardI.addEventListener('change', () => {
    field.isStandard = standardI.checked;
    standardHint.classList.toggle('hidden', !field.isStandard);
  });
  descI.addEventListener('input', () => {
    field.description = descI.value;
    autoDetectGvsFromDescription(field);
    refreshGvsCardForField(node, field);
  });
  node.querySelector('.remove-field').addEventListener('click', () => {
    state.fields = state.fields.filter(f => f.id !== field.id);
    node.remove();
    renderGlobalPicklists();
  });

  // Sources display
  const srcEl = node.querySelector('.field-sources');
  if (field.sources && field.sources.length) {
    srcEl.innerHTML = `<span class="text-slate-400">From:</span> ${field.sources.map(s => `<span class="inline-block bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded ml-1">${escapeHtml(s.label)}</span>`).join('')}`;
  }

  applyFieldConfig(node, field);
  setupGvsToggle(node, field);
  fieldsContainer.appendChild(node);
}
function setCounter(el, n, max) {
  el.textContent = `${n}/${max}`;
  el.classList.toggle('over', n > max);
}
function applyFieldConfig(node, field) {
  const t = (field.type || 'text').toLowerCase();
  node.querySelectorAll('[class*="field-config-"]').forEach(el => el.classList.add('hidden'));
  const setV = (sel, val) => { const e = node.querySelector(sel); if (e && val != null) e.value = val; };

  const bindDefault = (sel) => {
    const e = node.querySelector(sel);
    if (!e) return;
    e.value = field.default ?? '';
    e.oninput = () => { field.default = e.value; };
  };

  switch (t) {
    case 'text':
      node.querySelector('.field-config-text').classList.remove('hidden');
      setV('.field-length', field.length || 255);
      node.querySelector('.field-length').oninput = (e) => { field.length = parseInt(e.target.value, 10) || 255; };
      bindDefault('.field-config-text .field-default');
      break;
    case 'longtextarea':
      node.querySelector('.field-config-longtext').classList.remove('hidden');
      setV('.field-length-long', field.length || 32768);
      setV('.field-visible-lines', field.visibleLines || 3);
      node.querySelector('.field-length-long').oninput = (e) => { field.length = parseInt(e.target.value, 10) || 32768; };
      node.querySelector('.field-visible-lines').oninput = (e) => { field.visibleLines = parseInt(e.target.value, 10) || 3; };
      break;
    case 'richtext':
      node.querySelector('.field-config-longtext').classList.remove('hidden');
      setV('.field-length-long', field.length || 32768);
      setV('.field-visible-lines', field.visibleLines || 25);
      node.querySelector('.field-length-long').oninput = (e) => { field.length = parseInt(e.target.value, 10) || 32768; };
      node.querySelector('.field-visible-lines').oninput = (e) => { field.visibleLines = parseInt(e.target.value, 10) || 25; };
      break;
    case 'picklist':
    case 'multipicklist':
      node.querySelector('.field-config-picklist').classList.remove('hidden');
      setV('.field-values', (field.values || []).join('\n'));
      node.querySelector('.field-values').oninput = (e) => { field.values = parseValueLines(e.target.value); };
      bindDefault('.field-config-picklist .field-default');
      setV('.field-restricted', String(field.restricted));
      node.querySelector('.field-restricted').onchange = (e) => { field.restricted = e.target.value === 'true'; };
      break;
    case 'checkbox':
      node.querySelector('.field-config-checkbox').classList.remove('hidden');
      setV('.field-default-checkbox', String(field.default === true || field.default === 'true'));
      node.querySelector('.field-default-checkbox').onchange = (e) => { field.default = e.target.value === 'true'; };
      break;
    case 'number':
      node.querySelector('.field-config-number').classList.remove('hidden');
      bindDefault('.field-config-number .field-default');
      break;
    case 'currency':
      node.querySelector('.field-config-currency').classList.remove('hidden');
      bindDefault('.field-config-currency .field-default');
      break;
    case 'percent':
      node.querySelector('.field-config-percent').classList.remove('hidden');
      bindDefault('.field-config-percent .field-default');
      break;
    case 'date':
    case 'datetime':
    case 'time':
    case 'email':
    case 'phone':
    case 'url':
      node.querySelector('.field-config-default-only').classList.remove('hidden');
      bindDefault('.field-config-default-only .field-default');
      break;
    case 'lookup': {
      const block = node.querySelector('.field-config-lookup');
      block.classList.remove('hidden');
      block.querySelector('.field-delete-constraint-wrap').classList.remove('hidden');
      setV('.field-reference', field.referenceTo);
      setV('.field-delete-constraint', field.deleteConstraint || 'SetNull');
      block.querySelector('.field-reference').oninput = (e) => { field.referenceTo = e.target.value; };
      block.querySelector('.field-delete-constraint').onchange = (e) => { field.deleteConstraint = e.target.value; };
      break;
    }
    case 'masterdetail': {
      const block = node.querySelector('.field-config-lookup');
      block.classList.remove('hidden');
      block.querySelector('.field-delete-constraint-wrap').classList.add('hidden');
      setV('.field-reference', field.referenceTo);
      block.querySelector('.field-reference').oninput = (e) => { field.referenceTo = e.target.value; };
      break;
    }
    case 'formula':
      node.querySelector('.field-config-formula').classList.remove('hidden');
      setV('.field-formula', field.formula);
      setV('.field-formula-return', field.formulaReturnType);
      setV('.field-formula-blanks', field.formulaTreatBlanksAs);
      node.querySelector('.field-formula').oninput = (e) => { field.formula = e.target.value; };
      node.querySelector('.field-formula-return').onchange = (e) => { field.formulaReturnType = e.target.value; };
      node.querySelector('.field-formula-blanks').onchange = (e) => { field.formulaTreatBlanksAs = e.target.value; };
      break;
    case 'autonumber':
      node.querySelector('.field-config-autonumber').classList.remove('hidden');
      setV('.field-display-format', field.displayFormat);
      setV('.field-starting-number', field.startingNumber || 1);
      node.querySelector('.field-display-format').oninput = (e) => { field.displayFormat = e.target.value; };
      node.querySelector('.field-starting-number').oninput = (e) => { field.startingNumber = parseInt(e.target.value, 10) || 1; };
      break;
  }
}
function setupGvsToggle(node, field) {
  const useGvs = node.querySelector('.field-use-gvs');
  const gvsName = node.querySelector('.field-gvs-name');
  const inlineWrap = node.querySelector('.field-picklist-inline');
  if (!useGvs) return;
  const apply = () => {
    const on = useGvs.checked;
    gvsName.classList.toggle('hidden', !on);
    inlineWrap.classList.toggle('hidden', on);
  };
  useGvs.checked = !!field.globalPicklist;
  gvsName.value = field.globalPicklist || '';
  apply();
  useGvs.addEventListener('change', () => {
    field.globalPicklist = useGvs.checked ? (gvsName.value || '') : '';
    apply();
    renderGlobalPicklists();
  });
  gvsName.addEventListener('input', () => {
    field.globalPicklist = useGvs.checked ? gvsName.value : '';
    renderGlobalPicklists();
  });
}
function refreshGvsCardForField(node, field) {
  const useGvs = node.querySelector('.field-use-gvs');
  const gvsName = node.querySelector('.field-gvs-name');
  if (!useGvs) return;
  if (field.globalPicklist && !useGvs.checked) {
    useGvs.checked = true;
    gvsName.value = field.globalPicklist;
    useGvs.dispatchEvent(new Event('change'));
  }
}
function autoDetectGvsFromDescription(field) {
  const m = /global\s*(?:picklist|value\s*set|gvs)\s*[:\-]\s*([A-Za-z0-9_]+)/i.exec(field.description || '');
  if (m && !field.globalPicklist) {
    field.globalPicklist = m[1];
  }
}

// === Render: Global picklists ===
document.getElementById('addGvsBtn').addEventListener('click', () => {
  const g = { id: nextId('gvs'), name: '', values: [], sources: ['Added manually'] };
  state.globalPicklists.push(g);
  renderGlobalPicklists();
});
function renderGlobalPicklists() {
  // Sync: ensure any field.globalPicklist has a matching state entry
  const namesFromFields = new Set();
  for (const f of state.fields) {
    if (f.globalPicklist) namesFromFields.add(f.globalPicklist);
  }
  for (const name of namesFromFields) {
    if (!state.globalPicklists.find(g => g.name.toLowerCase() === name.toLowerCase())) {
      state.globalPicklists.push({ id: nextId('gvs'), name, values: [], sources: ['Auto-detected from field'] });
    }
  }

  globalPicklistsContainer.innerHTML = '';
  for (const g of state.globalPicklists) renderGvsCard(g);
}
function renderGvsCard(gvs) {
  const tpl = document.getElementById('gvsCardTemplate');
  const node = tpl.content.firstElementChild.cloneNode(true);
  node.dataset.gvsId = gvs.id;

  const nameI = node.querySelector('.gvs-name');
  const valuesI = node.querySelector('.gvs-values');
  const usageEl = node.querySelector('.gvs-usage');

  nameI.value = gvs.name;
  valuesI.value = (gvs.values || []).join('\n');
  const fieldsUsing = state.fields.filter(f => (f.globalPicklist || '').toLowerCase() === gvs.name.toLowerCase());
  usageEl.textContent = fieldsUsing.length
    ? `Used by ${fieldsUsing.length} field${fieldsUsing.length !== 1 ? 's' : ''}: ${fieldsUsing.map(f => f.apiName).join(', ')}`
    : 'Not referenced by any field yet.';

  nameI.addEventListener('input', () => {
    const old = gvs.name;
    gvs.name = nameI.value.trim();
    for (const f of state.fields) {
      if ((f.globalPicklist || '').toLowerCase() === old.toLowerCase()) f.globalPicklist = gvs.name;
    }
  });
  valuesI.addEventListener('input', () => { gvs.values = parseValueLines(valuesI.value); });
  node.querySelector('.remove-gvs').addEventListener('click', () => {
    state.globalPicklists = state.globalPicklists.filter(g => g.id !== gvs.id);
    for (const f of state.fields) {
      if ((f.globalPicklist || '').toLowerCase() === gvs.name.toLowerCase()) f.globalPicklist = '';
    }
    renderGlobalPicklists();
    renderFields();
  });

  globalPicklistsContainer.appendChild(node);
}

// === Manual add pipeline ===
document.getElementById('addPipelineBtn').addEventListener('click', () => {
  const objType = objectTypeSelect.value;
  const isLead = objType === 'Lead';
  const p = {
    id: nextId('pipeline'),
    sourceUploadId: null,
    sourceFilename: 'Manual',
    recordType: '',
    stageField: OBJECT_STAGE_FIELDS[objType] || (objType === 'CustomObject' ? 'Status__c' : 'StageName'),
    lostStage: isLead ? 'Disqualified' : 'Closed Lost',
    lostReasonField: isLead ? 'Disqualified_Reason__c' : 'Lost_Reason__c',
    stages: []
  };
  state.pipelines.push(p);
  reviewSection.classList.remove('hidden');
  renderPipelineBlock(p);
  refreshGenerateButtons();
});

// === Auto-add stage fields ===
function autoAddStageFields() {
  const byField = new Map();
  for (const p of state.pipelines) {
    if (!p.stageField) continue;
    const key = p.stageField;
    if (!byField.has(key)) byField.set(key, { values: new Set() });
    const e = byField.get(key);
    for (const s of p.stages) if (s.name) e.values.add(s.name);
    if (p.lostStage) e.values.add(p.lostStage);
  }
  for (const [stageField, info] of byField) {
    if (info.values.size === 0) continue;
    const existing = state.fields.find(f => f.apiName.toLowerCase() === stageField.toLowerCase());
    const isStandardField = !stageField.endsWith('__c');
    if (existing) {
      const merged = new Set([...(existing.values || []), ...info.values]);
      existing.values = Array.from(merged);
      if (existing.type !== 'multipicklist') existing.type = 'picklist';
      if (isStandardField) existing.isStandard = true;
    } else {
      const f = newBlankField();
      f.label = stageField === 'StageName' ? 'Stage' : 'Status';
      f.apiName = stageField;
      f.type = 'picklist';
      f.isStandard = isStandardField;
      f.values = Array.from(info.values);
      f.restricted = !isStandardField;
      f.sources = [{ kind: 'pipeline', label: 'Auto-added stage field' }];
      state.fields.push(f);
    }
  }
}

// === Generate ===
generateRulesBtn.addEventListener('click', generateRules);
generatePackageBtn.addEventListener('click', generatePackage);

function validateBeforeGen() {
  if (state.fields.length === 0 && state.pipelines.length === 0) {
    alert('Add at least one field or pipeline.');
    return false;
  }
  for (const p of state.pipelines) {
    if (!p.recordType.trim()) {
      alert(`Pipeline from "${p.sourceFilename}" needs a Record Type Developer Name.`);
      return false;
    }
  }
  return true;
}

function applyFieldTruncations() {
  const truncations = [];
  const collisions = new Set();
  for (const f of state.fields) {
    const origLabel = f.label;
    const origApi = f.apiName;
    f.label = truncateLabel(f.label);
    f.apiName = truncateApiName(f.apiName, collisions);
    collisions.add(f.apiName.toLowerCase());
    if (origLabel !== f.label) truncations.push(`Label "${origLabel}" → "${f.label}"`);
    if (origApi !== f.apiName) truncations.push(`API name "${origApi}" → "${f.apiName}"`);
  }
  return truncations;
}

async function generateRules() {
  generateStatus.textContent = '';
  if (!validateBeforeGen()) return;
  if (state.pipelines.length === 0) return;

  generateRulesBtn.disabled = true;
  generateRulesBtn.classList.add('opacity-60', 'cursor-not-allowed');
  generateStatus.textContent = 'Generating validation rules...';

  try {
    const target = readTargetObject();
    autoAddStageFields();
    state.lastFieldTruncations = applyFieldTruncations();
    renderFields();

    const allRules = [];
    const ruleTaken = new Set();
    for (const p of state.pipelines) {
      generateStatus.textContent = `Generating rules for ${p.recordType}...`;
      const rules = await buildRulesForPipeline(p, target.objectApiName);
      const abbr = abbreviateRecordType(p.recordType);
      for (const r of rules) {
        const finalName = truncateRuleName(`${abbr}_${r.name}`, ruleTaken);
        ruleTaken.add(finalName.toLowerCase());
        allRules.push({ ...r, name: finalName, sourceRecordType: p.recordType });
      }
    }

    state.lastRules = allRules;
    state.lastTarget = target;
    renderRules();
    rulesEditorSection.classList.remove('hidden');
    refreshGenerateButtons();
    generateStatus.textContent = 'Rules generated. Edit if needed, then click "Generate package".';
    rulesEditorSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    alert(`Generation failed: ${e.message}`);
    console.error(e);
    generateStatus.textContent = '';
  } finally {
    generateRulesBtn.disabled = false;
    generateRulesBtn.classList.remove('opacity-60', 'cursor-not-allowed');
  }
}

async function generatePackage() {
  generateStatus.textContent = '';
  if (!validateBeforeGen()) return;
  if (state.pipelines.length > 0 && state.lastRules.length === 0) {
    alert('Click "Generate validation rules" first.');
    return;
  }

  generatePackageBtn.disabled = true;
  generatePackageBtn.classList.add('opacity-60', 'cursor-not-allowed');
  generateStatus.textContent = 'Building package...';

  try {
    let target = state.lastTarget;
    let truncations = state.lastFieldTruncations || [];

    if (state.pipelines.length === 0) {
      // Field-only flow: prep target + truncate fields now
      target = readTargetObject();
      state.lastTarget = target;
      truncations = applyFieldTruncations();
      state.lastFieldTruncations = truncations;
      renderFields();
    } else {
      // Sync any in-place edits from rules editor cards
      readRulesFromUI();
    }

    const built = await buildZip(target, state.fields, state.lastRules, state.globalPicklists);
    lastPackageBlob = built.blob;
    const baseName = (target.objectApiName || 'package').toLowerCase().replace(/__c$/, '').replace(/[^a-z0-9]+/g, '-');
    lastPackageName = `cremanski-${baseName}-package.zip`;
    showInstall(built, target, truncations);
    chatSection.classList.remove('hidden');
    generateStatus.textContent = 'Done.';
  } catch (e) {
    alert(`Build failed: ${e.message}`);
    console.error(e);
    generateStatus.textContent = '';
  } finally {
    generatePackageBtn.disabled = false;
    generatePackageBtn.classList.remove('opacity-60', 'cursor-not-allowed');
  }
}

function refreshGenerateButtons() {
  const hasPipelines = state.pipelines.length > 0;
  const hasRules = state.lastRules && state.lastRules.length > 0;
  generateRulesBtn.classList.toggle('hidden', !hasPipelines);
  generateRulesBtn.textContent = hasRules ? 'Re-generate validation rules' : 'Generate validation rules';
  generatePackageBtn.disabled = hasPipelines && !hasRules;
}

function renderRules() {
  rulesContainer.innerHTML = '';
  for (const r of state.lastRules) renderRuleCard(r);
}

function renderRuleCard(rule) {
  const tpl = document.getElementById('ruleCardTemplate');
  const node = tpl.content.firstElementChild.cloneNode(true);

  const sourceEl = node.querySelector('.rule-source');
  if (rule.sourceRecordType) sourceEl.textContent = `Record Type: ${rule.sourceRecordType}`;

  const nameI = node.querySelector('.rule-name');
  const msgI = node.querySelector('.rule-message');
  const formulaI = node.querySelector('.rule-formula');
  nameI.value = rule.name || '';
  msgI.value = rule.errorMessage || '';
  formulaI.value = rule.formula || '';

  nameI.addEventListener('input', () => { rule.name = nameI.value; });
  msgI.addEventListener('input', () => { rule.errorMessage = msgI.value; });
  formulaI.addEventListener('input', () => { rule.formula = formulaI.value; });

  node.querySelector('.remove-rule').addEventListener('click', () => {
    state.lastRules = state.lastRules.filter(r => r !== rule);
    node.remove();
    refreshGenerateButtons();
  });

  rulesContainer.appendChild(node);
}

function readRulesFromUI() {
  if (rulesEditorSection.classList.contains('hidden')) return;
  const cards = rulesContainer.querySelectorAll('.rule-card');
  const rules = [];
  cards.forEach(card => {
    const name = card.querySelector('.rule-name').value.trim();
    const message = card.querySelector('.rule-message').value.trim();
    const formula = card.querySelector('.rule-formula').value.trim();
    if (name && formula) rules.push({ name, errorMessage: message, formula });
  });
  state.lastRules = rules;
}

function readTargetObject() {
  const objectType = objectTypeSelect.value;
  const isCustom = objectType === 'CustomObject';
  let objectApiName, objectExists = true, customLabel, customPlural, nameFieldType, autoNumberFormat;
  if (isCustom) {
    objectApiName = customObjectNameInput.value.trim() || 'CustomObject__c';
    if (!objectApiName.endsWith('__c')) objectApiName += '__c';
    objectExists = document.querySelector('input[name="objectExists"]:checked')?.value === 'exists';
    if (!objectExists) {
      customLabel = customObjectLabelInput.value.trim() || objectApiName.replace(/__c$/, '').replace(/_/g, ' ');
      customPlural = customObjectPluralInput.value.trim() || customLabel + 's';
      nameFieldType = nameFieldTypeSelect.value;
      autoNumberFormat = autoNumberFormatInput.value.trim() || 'A-{0000}';
    }
  } else {
    objectApiName = objectType;
  }
  return { objectType, objectApiName, isCustom, objectExists, customLabel, customPlural, nameFieldType, autoNumberFormat };
}

// === Build rules for one pipeline ===
async function buildRulesForPipeline(pipeline, objectApiName) {
  const { recordType, stageField, lostStage, lostReasonField, stages } = pipeline;
  const stagesWithFields = stages.filter(s => s.fields.length > 0);
  if (stagesWithFields.length === 0 && !lostReasonField) return [];

  const recordTypePrefix = recordType ? `\n  RecordType.DeveloperName = "${recordType}",` : '';

  const prompt = `You are a Salesforce expert generating validation rules. Output exact, syntactically valid Salesforce formulas — no explanation, no markdown.

CONTEXT:
- Object: **${objectApiName}**
- Stage/Status field: \`${stageField}\` (picklist)
${recordType ? `- Record Type filter: every formula starts with \`RecordType.DeveloperName = "${recordType}"\`` : '- No record type filter'}
- Lost stage name: "${lostStage}"
- Lost reason field: \`${lostReasonField}\` (picklist — \`ISBLANK(TEXT(${lostReasonField}))\`)

PIPELINE STAGES (in order, 1-based):
${stages.map((s, i) => `${i + 1}. "${s.name}"${s.fields.length ? `\n   Required when exiting:\n${s.fields.map(f => `   - "${f.label}" (api: ${f.apiName}, type: ${f.type})`).join('\n')}` : '   (no required fields)'}`).join('\n\n')}

GENERATION RULES:

A) For each stage with required fields (excluding the lost stage), produce ONE rule.
   - Name: \`{StageNameSanitized}_Fields\` (replace non-alphanumeric with _, collapse repeats, trim).
   - Error: \`You have to set the field X, Y, Z in order to move to the next stage\` ("field" if 1, "fields" if >1, labels comma-separated in order).
   - Formula structure (CUMULATIVE EXCLUSION — fires only when moving PAST this stage):
     AND with these in order:
     1. \`RecordType.DeveloperName = "..."\` (if set)
     2. \`ISCHANGED(${stageField})\`
     3. \`NOT(ISPICKVAL(${stageField}, "Stage 1 name"))\`
     4. ... one NOT line per stage from index 1 up to AND including index N
     5. \`NOT(ISPICKVAL(${stageField}, "${lostStage}"))\`
     6. Blank check:
        - 1 field: that check
        - >1 fields: \`OR(check1, check2, ...)\`
     Blank check per type:
        - checkbox → \`NOT(field_api)\`
        - picklist → \`ISBLANK(TEXT(field_api))\`
        - multipicklist → \`ISBLANK(field_api)\`
        - others → \`ISBLANK(field_api)\`
   - Format readably with 2-space indent inside AND.

B) Lost stage rule:
   - Name: \`{LostStageSanitized}_Reason_Required\`
   - Error: \`You have to set the field Lost Reason in order to mark this as ${lostStage}\`
   - Formula:
     \`\`\`
     AND(${recordTypePrefix}
       ISCHANGED(${stageField}),
       ISPICKVAL(${stageField}, "${lostStage}"),
       ISBLANK(TEXT(${lostReasonField}))
     )
     \`\`\`

OUTPUT — ONLY this JSON, no markdown:
{ "rules": [ { "name": "Rule_Name", "errorMessage": "...", "formula": "AND(\\n  ...\\n)" } ] }`;

  const text = await callClaude([{ role: 'user', content: prompt }], 8192);
  const parsed = parseJsonFromText(text);
  return parsed.rules || [];
}

// === XML generation ===
function fieldXml(field, gvsByName) {
  const t = (field.type || 'text').toLowerCase();
  const desc = field.description ? `\n        <description>${escapeXml(field.description)}</description>` : '';
  const head = `        <fullName>${escapeXml(field.apiName)}</fullName>
        <externalId>false</externalId>
        <label>${escapeXml(field.label)}</label>${desc}
        <required>false</required>
        <trackTrending>false</trackTrending>`;

  const usesGvs = (t === 'picklist' || t === 'multipicklist') && field.globalPicklist && gvsByName.has(field.globalPicklist.toLowerCase());
  const buildInlineValueSet = (values, restricted, defaultValue) => {
    const list = values.length ? values : ['Option 1', 'Option 2'];
    const items = list.map((v, i) => {
      const isDef = defaultValue ? v === defaultValue : i === 0;
      return `                <value><fullName>${escapeXml(v)}</fullName><default>${isDef ? 'true' : 'false'}</default><label>${escapeXml(v)}</label></value>`;
    }).join('\n');
    return `        <valueSet>
            <restricted>${restricted ? 'true' : 'false'}</restricted>
            <valueSetDefinition>
                <sorted>false</sorted>
${items}
            </valueSetDefinition>
        </valueSet>`;
  };
  const buildGvsValueSet = (name) => `        <valueSet>
            <restricted>true</restricted>
            <valueSetName>${escapeXml(name)}</valueSetName>
        </valueSet>`;

  switch (t) {
    case 'text':
      return `    <fields>
${head}
        <length>${field.length || 255}</length>
        <type>Text</type>
        <unique>false</unique>${field.default ? `\n        <defaultValue>${escapeXml(`"${field.default}"`)}</defaultValue>` : ''}
    </fields>`;
    case 'longtextarea':
      return `    <fields>
${head}
        <length>${field.length || 32768}</length>
        <type>LongTextArea</type>
        <visibleLines>${field.visibleLines || 3}</visibleLines>
    </fields>`;
    case 'richtext':
      return `    <fields>
${head}
        <length>${field.length || 32768}</length>
        <type>Html</type>
        <visibleLines>${field.visibleLines || 25}</visibleLines>
    </fields>`;
    case 'picklist':
      return `    <fields>
${head}
        <type>Picklist</type>
${usesGvs ? buildGvsValueSet(field.globalPicklist) : buildInlineValueSet(field.values || [], field.restricted, field.default)}
    </fields>`;
    case 'multipicklist':
      return `    <fields>
${head}
        <type>MultiselectPicklist</type>
        <visibleLines>4</visibleLines>
${usesGvs ? buildGvsValueSet(field.globalPicklist) : buildInlineValueSet(field.values || [], field.restricted, field.default)}
    </fields>`;
    case 'checkbox':
      return `    <fields>
        <fullName>${escapeXml(field.apiName)}</fullName>
        <defaultValue>${field.default === true || field.default === 'true' ? 'true' : 'false'}</defaultValue>
        <externalId>false</externalId>
        <label>${escapeXml(field.label)}</label>${desc}
        <trackTrending>false</trackTrending>
        <type>Checkbox</type>
    </fields>`;
    case 'number':
      return `    <fields>
${head}
        <precision>10</precision>
        <scale>0</scale>
        <type>Number</type>
        <unique>false</unique>${field.default ? `\n        <defaultValue>${escapeXml(field.default)}</defaultValue>` : ''}
    </fields>`;
    case 'currency':
      return `    <fields>
${head}
        <precision>12</precision>
        <scale>2</scale>
        <type>Currency</type>${field.default ? `\n        <defaultValue>${escapeXml(field.default)}</defaultValue>` : ''}
    </fields>`;
    case 'percent':
      return `    <fields>
${head}
        <precision>12</precision>
        <scale>2</scale>
        <type>Percent</type>${field.default ? `\n        <defaultValue>${escapeXml(field.default)}</defaultValue>` : ''}
    </fields>`;
    case 'date':
      return `    <fields>
${head}
        <type>Date</type>${field.default ? `\n        <defaultValue>${escapeXml(field.default)}</defaultValue>` : ''}
    </fields>`;
    case 'datetime':
      return `    <fields>
${head}
        <type>DateTime</type>${field.default ? `\n        <defaultValue>${escapeXml(field.default)}</defaultValue>` : ''}
    </fields>`;
    case 'time':
      return `    <fields>
${head}
        <type>Time</type>
    </fields>`;
    case 'email':
      return `    <fields>
${head}
        <type>Email</type>
        <unique>false</unique>${field.default ? `\n        <defaultValue>${escapeXml(`"${field.default}"`)}</defaultValue>` : ''}
    </fields>`;
    case 'phone':
      return `    <fields>
${head}
        <type>Phone</type>${field.default ? `\n        <defaultValue>${escapeXml(`"${field.default}"`)}</defaultValue>` : ''}
    </fields>`;
    case 'url':
      return `    <fields>
${head}
        <type>Url</type>${field.default ? `\n        <defaultValue>${escapeXml(`"${field.default}"`)}</defaultValue>` : ''}
    </fields>`;
    case 'lookup': {
      const ref = field.referenceTo || 'Account';
      const relName = field.apiName.replace(/__c$/, '');
      return `    <fields>
        <fullName>${escapeXml(field.apiName)}</fullName>
        <deleteConstraint>${field.deleteConstraint || 'SetNull'}</deleteConstraint>
        <externalId>false</externalId>
        <label>${escapeXml(field.label)}</label>${desc}
        <referenceTo>${escapeXml(ref)}</referenceTo>
        <relationshipLabel>${escapeXml(field.label)}</relationshipLabel>
        <relationshipName>${escapeXml(relName)}</relationshipName>
        <required>false</required>
        <trackTrending>false</trackTrending>
        <type>Lookup</type>
    </fields>`;
    }
    case 'masterdetail': {
      const ref = field.referenceTo || 'Account';
      const relName = field.apiName.replace(/__c$/, '');
      return `    <fields>
        <fullName>${escapeXml(field.apiName)}</fullName>
        <externalId>false</externalId>
        <label>${escapeXml(field.label)}</label>${desc}
        <referenceTo>${escapeXml(ref)}</referenceTo>
        <relationshipLabel>${escapeXml(field.label)}</relationshipLabel>
        <relationshipName>${escapeXml(relName)}</relationshipName>
        <reparentableMasterDetail>false</reparentableMasterDetail>
        <trackTrending>false</trackTrending>
        <type>MasterDetail</type>
        <writeRequiresMasterRead>false</writeRequiresMasterRead>
    </fields>`;
    }
    case 'formula': {
      const rt = field.formulaReturnType || 'Text';
      const blanks = field.formulaTreatBlanksAs || 'BlankAsBlank';
      return `    <fields>
        <fullName>${escapeXml(field.apiName)}</fullName>
        <externalId>false</externalId>
        <formula>${escapeXml(field.formula || '')}</formula>
        <formulaTreatBlanksAs>${blanks}</formulaTreatBlanksAs>
        <label>${escapeXml(field.label)}</label>${desc}
        <required>false</required>
        <trackTrending>false</trackTrending>
        <type>${rt}</type>
    </fields>`;
    }
    case 'autonumber':
      return `    <fields>
        <fullName>${escapeXml(field.apiName)}</fullName>
        <displayFormat>${escapeXml(field.displayFormat || 'A-{0000}')}</displayFormat>
        <externalId>false</externalId>
        <label>${escapeXml(field.label)}</label>${desc}
        <trackTrending>false</trackTrending>
        <type>AutoNumber</type>
    </fields>`;
    default:
      return `    <fields>
${head}
        <length>255</length>
        <type>Text</type>
        <unique>false</unique>
    </fields>`;
  }
}
function validationRuleXml(rule) {
  return `    <validationRules>
        <fullName>${escapeXml(rule.name)}</fullName>
        <active>true</active>
        <errorConditionFormula>${escapeXml(rule.formula)}</errorConditionFormula>
        <errorMessage>${escapeXml(rule.errorMessage)}</errorMessage>
    </validationRules>`;
}
function buildGlobalValueSetXml(name, values) {
  const list = values.length ? values : ['Option 1', 'Option 2'];
  const items = list.map(v => `    <customValue>
        <fullName>${escapeXml(v)}</fullName>
        <default>false</default>
        <label>${escapeXml(v)}</label>
    </customValue>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<GlobalValueSet xmlns="http://soap.sforce.com/2006/04/metadata">
${items}
    <masterLabel>${escapeXml(name)}</masterLabel>
    <sorted>false</sorted>
</GlobalValueSet>
`;
}
function buildStandardValueSetXml(svsName, values) {
  if (svsName === 'LeadStatus') return buildLeadStatusSvs(values);
  if (svsName === 'OpportunityStage') return buildOpportunityStageSvs(values);
  if (svsName === 'CaseStatus') return buildCaseStatusSvs(values);
  const items = values.map(v => `    <standardValue>
        <fullName>${escapeXml(v)}</fullName>
    </standardValue>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<StandardValueSet xmlns="http://soap.sforce.com/2006/04/metadata">
    <sorted>false</sorted>
${items}
</StandardValueSet>
`;
}
function buildLeadStatusSvs(values) {
  const items = values.map((v, i) => {
    const converted = i === values.length - 1;
    return `    <standardValue>
        <fullName>${escapeXml(v)}</fullName>
        <converted>${converted}</converted>
        <reviewed>false</reviewed>
    </standardValue>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<StandardValueSet xmlns="http://soap.sforce.com/2006/04/metadata">
    <sorted>false</sorted>
${items}
</StandardValueSet>
`;
}
function buildOpportunityStageSvs(values) {
  const wonR = /closed\s*won|^won$/i;
  const lostR = /closed\s*lost|^lost$/i;
  const nonClosed = values.filter(v => !wonR.test(v) && !lostR.test(v));
  const prob = (n) => {
    if (wonR.test(n)) return 100;
    if (lostR.test(n)) return 0;
    const i = nonClosed.indexOf(n);
    return Math.round(10 + (i / Math.max(nonClosed.length - 1, 1)) * 80);
  };
  const items = values.map(v => {
    const won = wonR.test(v), lost = lostR.test(v);
    return `    <standardValue>
        <fullName>${escapeXml(v)}</fullName>
        <closed>${won || lost}</closed>
        <forecastCategory>${won ? 'Closed' : lost ? 'Omitted' : 'Pipeline'}</forecastCategory>
        <probability>${prob(v)}</probability>
        <won>${won}</won>
    </standardValue>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<StandardValueSet xmlns="http://soap.sforce.com/2006/04/metadata">
    <sorted>false</sorted>
${items}
</StandardValueSet>
`;
}
function buildCaseStatusSvs(values) {
  const closedR = /^closed/i;
  const items = values.map(v => `    <standardValue>
        <fullName>${escapeXml(v)}</fullName>
        <closed>${closedR.test(v)}</closed>
    </standardValue>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<StandardValueSet xmlns="http://soap.sforce.com/2006/04/metadata">
    <sorted>false</sorted>
${items}
</StandardValueSet>
`;
}

// === Build ZIP ===
async function buildZip(target, fields, rules, globalPicklists) {
  const { objectApiName, objectType, isCustom, objectExists, customLabel, customPlural, nameFieldType, autoNumberFormat } = target;

  // GVS index
  const usedGvsNames = new Set();
  for (const f of fields) {
    if ((f.type === 'picklist' || f.type === 'multipicklist') && f.globalPicklist) usedGvsNames.add(f.globalPicklist.toLowerCase());
  }
  const gvsByName = new Map();
  for (const g of globalPicklists) gvsByName.set(g.name.toLowerCase(), g);

  // Split fields
  const customFields = [];
  const skippedStandard = [];
  const standardSvs = [];
  const unmappedStandardPicklists = [];
  const seenSvs = new Set();
  const seen = new Set();
  for (const f of fields) {
    if (!f.apiName || !f.label) continue;
    if (seen.has(f.apiName.toLowerCase())) continue;
    seen.add(f.apiName.toLowerCase());
    if (f.isStandard) {
      if (f.type === 'picklist' || f.type === 'multipicklist') {
        const svsKey = `${objectType}.${f.apiName}`;
        const svsName = STANDARD_VALUE_SET_MAP[svsKey];
        if (svsName && (f.values || []).length) {
          if (!seenSvs.has(svsName)) {
            seenSvs.add(svsName);
            standardSvs.push({ name: svsName, values: f.values });
          }
        } else if (svsName) {
          unmappedStandardPicklists.push(`${f.apiName} (no values)`);
        } else {
          unmappedStandardPicklists.push(f.apiName);
        }
      } else {
        skippedStandard.push(f.apiName);
      }
    } else {
      customFields.push(f);
    }
  }

  const fieldsXml = customFields.map(f => fieldXml(f, gvsByName)).join('\n');
  const rulesXml = rules.map(validationRuleXml).join('\n');
  const innerParts = [fieldsXml, rulesXml].filter(Boolean);

  let objectXml;
  if (isCustom && !objectExists) {
    const niceLabel = customLabel || objectApiName.replace(/__c$/, '').replace(/_/g, ' ');
    const nameField = nameFieldType === 'AutoNumber'
      ? `    <nameField>
        <displayFormat>${escapeXml(autoNumberFormat || 'A-{0000}')}</displayFormat>
        <label>${escapeXml(niceLabel)} Name</label>
        <type>AutoNumber</type>
    </nameField>`
      : `    <nameField>
        <label>${escapeXml(niceLabel)} Name</label>
        <type>Text</type>
    </nameField>`;
    objectXml = `<?xml version="1.0" encoding="UTF-8"?>
<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">
    <deploymentStatus>Deployed</deploymentStatus>
    <description>Generated by Cremanski Superbuilder</description>
    <enableActivities>true</enableActivities>
    <enableHistory>true</enableHistory>
    <enableReports>true</enableReports>
    <enableSearch>true</enableSearch>
    <label>${escapeXml(niceLabel)}</label>
${nameField}
    <pluralLabel>${escapeXml(customPlural || niceLabel + 's')}</pluralLabel>
    <sharingModel>ReadWrite</sharingModel>
${innerParts.join('\n')}
</CustomObject>
`;
  } else {
    objectXml = `<?xml version="1.0" encoding="UTF-8"?>
<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">
${innerParts.join('\n')}
</CustomObject>
`;
  }

  // package.xml
  const fieldMembers = customFields.map(f => `        <members>${escapeXml(objectApiName)}.${escapeXml(f.apiName)}</members>`).join('\n');
  const ruleMembers = rules.map(r => `        <members>${escapeXml(objectApiName)}.${escapeXml(r.name)}</members>`).join('\n');
  const svsMembers = standardSvs.map(s => `        <members>${escapeXml(s.name)}</members>`).join('\n');
  const usedGvs = globalPicklists.filter(g => usedGvsNames.has(g.name.toLowerCase()));
  const gvsMembers = usedGvs.map(g => `        <members>${escapeXml(g.name)}</members>`).join('\n');

  let typesBlocks = '';
  if (isCustom && !objectExists) typesBlocks += `    <types>\n        <members>${escapeXml(objectApiName)}</members>\n        <name>CustomObject</name>\n    </types>\n`;
  if (customFields.length) typesBlocks += `    <types>\n${fieldMembers}\n        <name>CustomField</name>\n    </types>\n`;
  if (rules.length) typesBlocks += `    <types>\n${ruleMembers}\n        <name>ValidationRule</name>\n    </types>\n`;
  if (standardSvs.length) typesBlocks += `    <types>\n${svsMembers}\n        <name>StandardValueSet</name>\n    </types>\n`;
  if (usedGvs.length) typesBlocks += `    <types>\n${gvsMembers}\n        <name>GlobalValueSet</name>\n    </types>\n`;

  const packageXml = `<?xml version="1.0" encoding="UTF-8"?>
<Package xmlns="http://soap.sforce.com/2006/04/metadata">
${typesBlocks}    <version>${SF_API_VERSION}</version>
</Package>
`;

  const zip = new JSZip();
  zip.file('package.xml', packageXml);
  zip.file(`objects/${objectApiName}.object`, objectXml);
  for (const s of standardSvs) zip.file(`standardValueSets/${s.name}.standardValueSet`, buildStandardValueSetXml(s.name, s.values));
  for (const g of usedGvs) zip.file(`globalValueSets/${g.name}.globalValueSet`, buildGlobalValueSetXml(g.name, g.values));

  const blob = await zip.generateAsync({ type: 'blob' });
  return {
    blob,
    objectApiName,
    fieldCount: customFields.length,
    ruleCount: rules.length,
    svsCount: standardSvs.length,
    gvsCount: usedGvs.length,
    skippedStandard,
    unmappedStandardPicklists,
    objectGenerated: isCustom && !objectExists
  };
}

// === Install ===
function showInstall(built, target, truncations) {
  const section = document.getElementById('installSection');
  section.classList.remove('hidden');
  document.getElementById('packageFilename').textContent = lastPackageName;

  const parts = [];
  if (built.objectGenerated) parts.push(`new ${built.objectApiName} object`);
  if (built.fieldCount) parts.push(`${built.fieldCount} custom field${built.fieldCount !== 1 ? 's' : ''}`);
  if (built.ruleCount) parts.push(`${built.ruleCount} validation rule${built.ruleCount !== 1 ? 's' : ''}`);
  if (built.svsCount) parts.push(`${built.svsCount} standard value set${built.svsCount !== 1 ? 's' : ''}`);
  if (built.gvsCount) parts.push(`${built.gvsCount} global value set${built.gvsCount !== 1 ? 's' : ''}`);
  document.getElementById('packageSummary').textContent = (parts.join(' + ') || 'empty package') + (built.objectGenerated ? '' : ` on ${built.objectApiName}`);

  const notices = [];
  if (truncations.length) notices.push({ tone: 'amber', html: `<strong>Truncated to fit 40-char limit:</strong><ul class="list-disc ml-5 mt-1">${truncations.map(t => `<li>${escapeHtml(t)}</li>`).join('')}</ul>` });
  if (built.skippedStandard.length) notices.push({ tone: 'slate', html: `<strong>Skipped standard non-picklist fields</strong> (no metadata to deploy): ${built.skippedStandard.map(escapeHtml).join(', ')}` });
  if (built.unmappedStandardPicklists.length) notices.push({ tone: 'amber', html: `<strong>Unmapped standard picklists</strong> — add values manually in Setup: ${built.unmappedStandardPicklists.map(escapeHtml).join(', ')}` });
  document.getElementById('installNotices').innerHTML = notices.map(n => {
    const cls = n.tone === 'amber' ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-slate-50 border-slate-200 text-slate-700';
    return `<div class="border rounded p-3 text-xs mb-2 ${cls}">${n.html}</div>`;
  }).join('');

  const dirName = lastPackageName.replace(/\.zip$/, '');
  document.getElementById('sfdxSandbox').textContent =
`# Authenticate to your sandbox (once)
sf org login web -r https://test.salesforce.com -a my-sandbox

# Unzip the downloaded file, then deploy:
sf project deploy start --metadata-dir ${dirName} -o my-sandbox`;

  document.getElementById('sfdxProd').textContent =
`# Authenticate to production (once)
sf org login web -r https://login.salesforce.com -a my-prod

# Always validate first:
sf project deploy validate --metadata-dir ${dirName} -o my-prod

# Then deploy:
sf project deploy start --metadata-dir ${dirName} -o my-prod`;

  section.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

document.getElementById('downloadPackageBtn').addEventListener('click', () => {
  if (!lastPackageBlob) return;
  const url = URL.createObjectURL(lastPackageBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = lastPackageName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

// === Refine chat ===
chatSendBtn.addEventListener('click', sendChat);
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    sendChat();
  }
});

async function sendChat() {
  const msg = chatInput.value.trim();
  if (!msg) return;
  if (!state.lastTarget) {
    pushChatMessage('error', 'Generate the package first before refining.');
    return;
  }
  chatInput.value = '';
  pushChatMessage('user', msg);
  state.chatHistory.push({ role: 'user', content: msg });
  chatSendBtn.disabled = true;
  chatStatus.textContent = 'Asking Claude...';
  try {
    const result = await runChatTurn();
    pushChatMessage('assistant', result.summary || 'Done.');
    state.chatHistory.push({ role: 'assistant', content: result.summary || 'Done.' });
    await applyChatConfig(result.config);
    chatStatus.textContent = 'Applied. ZIP regenerated, click "Download ZIP" again to get the new file.';
  } catch (e) {
    pushChatMessage('error', e.message);
    chatStatus.textContent = '';
    console.error(e);
  } finally {
    chatSendBtn.disabled = false;
  }
}

function pushChatMessage(role, text) {
  const div = document.createElement('div');
  const safe = escapeHtml(text);
  if (role === 'user') {
    div.className = 'flex justify-end';
    div.innerHTML = `<div class="navy-bg text-white text-sm rounded-lg px-3 py-2 max-w-[80%] whitespace-pre-wrap">${safe}</div>`;
  } else if (role === 'assistant') {
    div.className = 'flex justify-start';
    div.innerHTML = `<div class="bg-slate-100 border border-slate-200 text-slate-800 text-sm rounded-lg px-3 py-2 max-w-[80%] whitespace-pre-wrap">${safe}</div>`;
  } else {
    div.className = 'flex justify-start';
    div.innerHTML = `<div class="bg-red-50 border border-red-200 text-red-800 text-sm rounded-lg px-3 py-2 max-w-[80%] whitespace-pre-wrap">${safe}</div>`;
  }
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function buildChatSnapshot() {
  return {
    targetObject: state.lastTarget,
    fields: state.fields.map(f => ({
      label: f.label, apiName: f.apiName, type: f.type, isStandard: f.isStandard,
      values: f.values, default: f.default, restricted: f.restricted,
      length: f.length, visibleLines: f.visibleLines, precision: f.precision, scale: f.scale,
      formula: f.formula, formulaReturnType: f.formulaReturnType, formulaTreatBlanksAs: f.formulaTreatBlanksAs,
      referenceTo: f.referenceTo, deleteConstraint: f.deleteConstraint,
      displayFormat: f.displayFormat, startingNumber: f.startingNumber,
      description: f.description, globalPicklist: f.globalPicklist
    })),
    pipelines: state.pipelines.map(p => ({
      recordType: p.recordType, stageField: p.stageField,
      lostStage: p.lostStage, lostReasonField: p.lostReasonField,
      stages: p.stages.map(s => ({ name: s.name, fields: s.fields.map(f => ({ label: f.label, apiName: f.apiName, type: f.type })) }))
    })),
    globalPicklists: state.globalPicklists.map(g => ({ name: g.name, values: g.values })),
    rules: state.lastRules.map(r => ({ name: r.name, errorMessage: r.errorMessage, formula: r.formula }))
  };
}

async function runChatTurn() {
  const snapshot = buildChatSnapshot();
  const system = `You modify a Salesforce metadata package configuration based on user requests. The current configuration is:

${JSON.stringify(snapshot, null, 2)}

Each turn, the user asks for a change (or pastes a deploy error). Apply the change and return a complete updated configuration.

Return ONLY this JSON, no markdown fences, no commentary:
{
  "summary": "1-3 short sentences describing what you changed",
  "config": {
    "targetObject": { ...same shape as input.targetObject; keep unchanged unless user requests... },
    "fields": [ ...full field objects, same shape as input.fields... ],
    "pipelines": [ ...full pipeline objects with stages and stage.fields... ],
    "globalPicklists": [ ...same shape... ],
    "rules": [ { "name": "...", "errorMessage": "...", "formula": "..." } ]
  }
}

CONSTRAINTS:
- API names must end with __c for custom fields, max 40 chars including __c.
- Labels max 40 chars.
- Validation rule names max 40 chars.
- Currency / percent: precision=12, scale=2. Number: precision=10, scale=0. Don't echo these in the config — they're applied at XML build time.
- Picklist values are stored in the field's "values" array, or via "globalPicklist" name (referencing a GlobalValueSet in globalPicklists).
- For pipeline stage.fields, the entries are LIGHT references with {label, apiName, type} only. Full metadata lives in the top-level fields array, keyed by apiName.
- If you add a new field, also include it in the top-level fields array with full metadata.
- If a Workbench / SFDX deploy error was pasted, parse the error and fix the offending field / rule / metadata. Explain the fix in summary.
- If the request cannot be applied, leave config exactly as input and explain why in summary.
- Keep formula strings as raw Salesforce formula text (no escape, no markdown).
`;

  const messages = state.chatHistory.map(m => ({ role: m.role, content: m.content }));
  const text = await callClaude(messages, 8192, system);
  return parseJsonFromText(text);
}

async function applyChatConfig(config) {
  if (!config) return;
  state.ids.field = 0; state.ids.pipeline = 0; state.ids.stage = 0; state.ids.gvs = 0;

  state.fields = (config.fields || []).map(f => ({
    id: nextId('field'),
    label: f.label || '', apiName: f.apiName || '', type: (f.type || 'text').toLowerCase(),
    isStandard: !!f.isStandard, values: Array.isArray(f.values) ? f.values : [],
    default: f.default ?? '', restricted: !!f.restricted,
    length: f.length || null, visibleLines: f.visibleLines || null,
    precision: f.precision || null, scale: f.scale || null,
    formula: f.formula || '', formulaReturnType: f.formulaReturnType || 'Text',
    formulaTreatBlanksAs: f.formulaTreatBlanksAs || 'BlankAsBlank',
    referenceTo: f.referenceTo || '', deleteConstraint: f.deleteConstraint || 'SetNull',
    displayFormat: f.displayFormat || '', startingNumber: f.startingNumber || 1,
    description: f.description || '', globalPicklist: f.globalPicklist || '',
    sources: f.sources || [{ kind: 'chat', label: 'Modified via chat' }]
  }));
  state.pipelines = (config.pipelines || []).map(p => ({
    id: nextId('pipeline'),
    sourceUploadId: null,
    sourceFilename: p.sourceFilename || 'Chat',
    recordType: p.recordType || '',
    stageField: p.stageField || 'StageName',
    lostStage: p.lostStage || 'Closed Lost',
    lostReasonField: p.lostReasonField || 'Lost_Reason__c',
    stages: (p.stages || []).map(s => ({
      id: nextId('stage'),
      name: s.name || '',
      fields: (s.fields || []).map(f => ({ label: f.label || '', apiName: f.apiName || '', type: (f.type || 'text').toLowerCase() }))
    }))
  }));
  state.globalPicklists = (config.globalPicklists || []).map(g => ({
    id: nextId('gvs'),
    name: g.name || '',
    values: Array.isArray(g.values) ? g.values : [],
    sources: ['Modified via chat']
  }));
  if (Array.isArray(config.rules)) state.lastRules = config.rules;

  renderFields();
  renderPipelines();
  renderGlobalPicklists();
  renderRules();
  rulesEditorSection.classList.toggle('hidden', state.lastRules.length === 0);
  refreshGenerateButtons();
  await rebuildZipFromState();
}

async function rebuildZipFromState() {
  if (!state.lastTarget) return;
  const target = state.lastTarget;
  const truncations = [];
  const collisions = new Set();
  for (const f of state.fields) {
    const origLabel = f.label;
    const origApi = f.apiName;
    f.label = truncateLabel(f.label);
    f.apiName = truncateApiName(f.apiName, collisions);
    collisions.add(f.apiName.toLowerCase());
    if (origLabel !== f.label) truncations.push(`Label "${origLabel}" → "${f.label}"`);
    if (origApi !== f.apiName) truncations.push(`API name "${origApi}" → "${f.apiName}"`);
  }
  const ruleTaken = new Set();
  state.lastRules = state.lastRules.map(r => {
    const finalName = truncateRuleName(r.name, ruleTaken);
    ruleTaken.add(finalName.toLowerCase());
    return { ...r, name: finalName };
  });
  const built = await buildZip(target, state.fields, state.lastRules, state.globalPicklists);
  lastPackageBlob = built.blob;
  showInstall(built, target, truncations);
}

// init
applyObjectTypeUI(objectTypeSelect.value);
refreshGenerateButtons();
