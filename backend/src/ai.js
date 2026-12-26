/**
 * Optional AI bonus: turn a plain-English request into a VM size + image.
 * Uses a free Hugging Face model when HF_TOKEN is set; otherwise a transparent
 * rule-based parser so the feature always works (and never needs a card).
 */
const { config } = require('./config');

const IMAGE_IDS = config.images.map((i) => i.id);

function pickImage(text) {
  const t = text.toLowerCase();
  if (/windows|\.net|powershell|win server/.test(t)) return 'windows-server-2022';
  if (/fedora/.test(t)) return 'fedora-40';
  if (/rocky|rhel|red hat|centos|enterprise linux/.test(t)) return 'rocky-9';
  if (/debian/.test(t)) return 'debian-12';
  return 'ubuntu-24.04';
}

function slug(text) {
  const t = text.toLowerCase();
  const map = [
    [/python/, 'python-lab'], [/machine learning|ml|ai\b|neural|deep learning/, 'ml-lab'],
    [/java(?!script)/, 'java-lab'], [/web|node|express|react|flask|django/, 'web-dev'],
    [/database|sql|postgres|mongo|mysql/, 'db-server'], [/data science|pandas|analytics|jupyter/, 'data-lab'],
    [/c\+\+|cpp|dsa|algorithms/, 'dsa-lab'], [/docker|kubernetes|container/, 'container-host'],
    [/windows|\.net/, 'windows-box'], [/test|demo|sandbox/, 'sandbox'],
  ];
  for (const [re, name] of map) if (re.test(t)) return name;
  return 'lab-vm';
}

function parseStudents(text) {
  const m = text.match(/(\d+)\s*(students?|users?|people|seats|devices?|learners?)/i);
  if (m) return Number(m[1]);
  const m2 = text.match(/(?:for|of)\s+(\d+)\b/i);
  return m2 ? Number(m2[1]) : null;
}

/** Deterministic fallback: transparent sizing table. */
function heuristic(prompt) {
  const text = String(prompt || '');
  const students = parseStudents(text);
  const n = students || 1;
  let vcpu;
  let ramGB;
  if (n <= 5) [vcpu, ramGB] = [1, 2];
  else if (n <= 15) [vcpu, ramGB] = [2, 4];
  else if (n <= 30) [vcpu, ramGB] = [4, 8];
  else if (n <= 60) [vcpu, ramGB] = [8, 16];
  else if (n <= 120) [vcpu, ramGB] = [12, 24];
  else [vcpu, ramGB] = [16, 32];

  const t = text.toLowerCase();
  const reasons = [];
  if (students) reasons.push(`${students} students`);

  if (/\b(ml|ai|machine learning|deep learning|neural|model training|gpu|cuda|tensorflow|pytorch)\b/.test(t)) {
    vcpu += 4;
    ramGB = Math.round(ramGB * 1.5);
    reasons.push('ML/AI workload gets extra vCPU and 1.5× RAM');
  }
  if (/database|sql|postgres|mongo|mysql|in-memory|redis|analytics|big data/.test(t)) {
    ramGB += 8;
    reasons.push('data workload gets extra RAM');
  }
  if (/light|small|tiny|simple|basic|demo|sandbox|one student|just a/.test(t)) {
    vcpu = Math.max(1, vcpu - 1);
    ramGB = Math.max(2, ramGB - 2);
    reasons.push('lightweight request trimmed down');
  }
  vcpu = Math.min(config.limits.maxVcpuPerVm, Math.max(1, vcpu));
  ramGB = Math.min(config.limits.maxRamPerVm, Math.max(1, ramGB));

  const image = pickImage(text);
  const img = config.images.find((i) => i.id === image);
  if (/windows/i.test(t)) reasons.push('Windows requested');
  else reasons.push(`${img.family} preference`);

  return {
    source: 'heuristic',
    model: null,
    name: slug(text),
    vcpu,
    ramGB,
    image,
    imageName: img.name,
    rationale: `Sized for ${reasons.join('; ')}.`,
  };
}

function sanitize(parsed, fallback) {
  const vcpu = Math.round(Number(parsed.vcpu));
  const ramGB = Math.round(Number(parsed.ramGB));
  if (!Number.isInteger(vcpu) || vcpu < config.limits.minVcpuPerVm || vcpu > config.limits.maxVcpuPerVm) return null;
  if (!Number.isFinite(ramGB) || ramGB < config.limits.minRamPerVm || ramGB > config.limits.maxRamPerVm) return null;
  if (!IMAGE_IDS.includes(parsed.image)) return null;
  const img = config.images.find((i) => i.id === parsed.image);
  const name = String(parsed.name || fallback.name).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || fallback.name;
  return {
    source: 'huggingface',
    model: config.runtime.hfModel,
    name,
    vcpu,
    ramGB,
    image: parsed.image,
    imageName: img.name,
    rationale: String(parsed.rationale || fallback.rationale).slice(0, 400),
  };
}

async function askHuggingFace(prompt, fallback) {
  const sys = [
    'You size virtual machines for a college cloud lab. Reply ONLY with JSON.',
    `Pick vcpu 1-${config.limits.maxVcpuPerVm}, ramGB 1-${config.limits.maxRamPerVm}, image from: ${IMAGE_IDS.join(', ')}.`,
    'Return: {"name":"slug-like-python-lab","vcpu":4,"ramGB":8,"image":"ubuntu-24.04","rationale":"one sentence"}',
  ].join(' ');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch('https://router.huggingface.co/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.runtime.hfToken}` },
      body: JSON.stringify({
        model: config.runtime.hfModel,
        messages: [{ role: 'system', content: sys }, { role: 'user', content: String(prompt).slice(0, 500) }],
        temperature: 0.2,
        max_tokens: 220,
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HF HTTP ${res.status}`);
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content || '';
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('HF reply had no JSON');
    const clean = sanitize(JSON.parse(match[0]), fallback);
    if (!clean) throw new Error('HF reply failed validation');
    return clean;
  } finally {
    clearTimeout(timer);
  }
}

async function interpret(prompt) {
  const text = String(prompt || '').trim();
  if (!text) return { error: 'prompt is required' };
  if (text.length > 600) return { error: 'prompt must be 600 characters or fewer' };
  const fallback = heuristic(text);
  if (config.runtime.hfToken) {
    try {
      return await askHuggingFace(text, fallback);
    } catch (err) {
      return { ...fallback, note: `Hugging Face unavailable (${err.message}); used built-in parser` };
    }
  }
  return { ...fallback, note: 'HF_TOKEN not set — used built-in parser' };
}

module.exports = { interpret, heuristic };
