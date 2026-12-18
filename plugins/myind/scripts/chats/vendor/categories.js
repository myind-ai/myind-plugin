// VENDORED: copied unchanged from ai-chat-organizer/categories.js at commit 9b95e0f. Do not edit here: change the extension and copy again (tools/chats/vendor.test.mjs checks the copy).
// categories.js — v7.1 Auto-categorisation. Local, deterministic, no server, no API key.
// Problem with v7.0: ONE flat list of 7 generic categories, set once to "Other"
// on save, and captures had NO category at all. A reel about video editing,
// an app build, and a marketing chat all landed in the same pile.
// Fix: 10 categories + a weighted classifier that runs on EVERYTHING —
// chats (on save), captures (on save), memories (on save), and on demand
// ("Auto-categorise all") for the backlog. User override is sacred:
// categorySource='user' is never overwritten except by an explicit Force re-run.
//
// How it works:
//  1) Weighted phrases. Title x3, tags x2.5, first prompt / caption x2, body x1.
//     Phrases beat single words ("freeze person" > "freeze", "app idea" != "build app").
//  2) Primary + secondary. If 2nd score >= 55% of 1st, it is kept as secondary
//     ("Hair tracking app" = App & Product Build + Health & Habits). Filters
//     match primary OR secondary, so nothing gets lost in a mixed chat.
//  3) Confidence + margin. High = top score strong AND clear margin.
//     Low / tie = suggested only, never forced — item stays "Other / needs review"
//     with the suggestion shown for one-click Accept.
//  4) Type bonus. A captured reel gets +8 to Reels & Video Editing, a captured
//     post about an app does NOT — the text still wins if it clearly dominates.
export const CATS = [
  'Reels & Video Editing',
  'App & Product Build',
  'Marketing & Growth',
  'Story & Game Worlds',
  'Business & Ideas',
  'Writing & Content',
  'Research & Learning',
  'Health & Habits',
  'Design & Media',
  'Other',
];
// Old v6/v7.0 names -> v7.1 names. Used by migration / recategorise.
export const CATEGORY_MAP = {
  'Code & Build': 'App & Product Build',
  'Writing & Stories': 'Writing & Content',
  'Business & Ideas': 'Business & Ideas',
  'Research & Learning': 'Research & Learning',
  'Health & Habits': 'Health & Habits',
  'Design & Media': 'Design & Media',
  'Other': 'Other',
};
export function migrateCategory(old){
  if(!old) return 'Other';
  return CATEGORY_MAP[old] || (CATS.includes(old) ? old : 'Other');
}
// [phrase, weight] — keep phrases first, longest wins in scoring (we cap per-phrase
// occurrences so one repeated word cannot swamp a chat).
const RULES = {
  'Reels & Video Editing': [
    ['freeze person', 32], ['background moves', 32], ['reel effect', 30], ['video editing', 28],
    ['reel editing', 28], ['freeze frame', 26], ['instagram reel', 22], ['reels generation', 22],
    ['reel', 14], ['reels', 14], ['video edit', 20], ['ffmpeg', 24], ['capcut', 24],
    ['premiere', 16], ['after effects', 20], ['transition', 12], ['color grade', 16],
    ['keyframe', 16], ['b-roll', 16], ['b roll', 16], ['motion', 8], ['clip', 8],
    ['timeline', 10], ['vertical video', 18], ['shorts', 12], ['youtube shorts', 16],
    ['video creation', 18], ['reel style', 18], ['editing effect', 22], ['segment person', 22],
    ['mask', 8], ['slow motion', 12], ['loop', 8], ['green screen', 12],
  ],
  'App & Product Build': [
    ['flutter', 26], ['flutter app', 30], ['build app', 26], ['gallery app', 28],
    ['photo_manager', 22], ['drift', 14], ['firebase', 16], ['deploy', 14],
    ['implement', 14], ['codebase', 16], ['github', 10], ['api', 10],
    ['bug', 12], ['fix bug', 18], ['feature', 10], ['add feature', 18],
    ['adr', 20], ['prd', 16], ['app development', 24], ['android', 14], ['ios app', 16],
    ['dart', 18], ['react native', 20], ['python', 12], ['javascript', 12],
    ['typescript', 12], ['database', 10], ['login', 8], ['ui flow', 10],
    ['prototype', 12], ['mvp', 14], ['playable', 14], ['html prototype', 18], ['tracking app', 26], ['ai companion', 22], ['companion app', 24], ['companion', 10],
    ['claude', 8], ['cursor', 8], ['app store', 10], ['apk', 14],
    ['app', 6], ['coding', 14], ['program', 8],
  ],
  'Marketing & Growth': [
    ['go viral', 28], ['viral', 20], ['fomo', 26], ['monetization', 24], ['monetise', 24],
    ['monetize', 24], ['paid conversion', 26], ['app store optimization', 26], ['aso', 14],
    ['growth', 12], ['retention', 16], ['funnel', 16], ['pricing', 16], ['price', 8],
    ['launch', 12], ['distribution', 14], ['seo', 14], ['algorithm', 12],
    ['engagement', 14], ['followers', 14], ['reach', 10], ['conversion', 16],
    ['cta', 12], ['call to action', 14], ['hook', 12], ['hooks', 12],
    ['thumbnail click', 14], ['clickbait', 14], ['ads', 10], ['advertising', 12],
    ['marketing', 24], ['promotion', 14], ['promote', 12], ['sales', 10],
    ['user acquisition', 22], ['downloads', 12], ['install', 8], ['keyword ranking', 18],
    ['weak competition', 16], ['abandoned', 10], ['rank top', 16],
  ],
  'Story & Game Worlds': [
    ['solo levelling', 30], ['solo leveling', 30], ['system reward', 28], ['system giving', 24],
    ['story world', 28], ['chat world', 28], ['chat scene', 24], ['roleplay', 24],
    ['role play', 20], ['cliffhanger', 22], ['web-series', 20], ['web series', 20],
    ['before life', 26], ['reborn life', 26], ['reborn', 14], ['quest', 12],
    ['achievement', 12], ['level up', 16], ['game', 10], ['gaming', 10],
    ['character', 10], ['fantasy', 12], ['live fantasies', 22], ['living scene', 22],
    ['story chat', 24], ['story app', 20], ['episode', 10], ['plot', 10],
    ['drishan', 10],
  ],
  'Business & Ideas': [
    ['business idea', 26], ['startup', 20], ['business', 10], ['idea validation', 24],
    ['should i make', 22], ['should i build', 22], ['winning idea', 24],
    ['china', 14], ['copy', 8], ['smart copy', 22], ['earning', 16],
    ['earn money', 22], ['passive income', 22], ['revenue', 16], ['market', 10],
    ['competitor', 14], ['competition', 12], ['kavana', 12], ['freelance', 14],
    ['agency', 12], ['dropshipping', 20], ['brand', 10], ['heldee life', 8],
  ],
  'Writing & Content': [
    ['lyrics', 28], ['marathi song', 30], ['song lyrics', 28], ['poem', 20],
    ['poetry', 18], ['script', 14], ['screenplay', 16], ['caption', 10],
    ['blog', 12], ['essay', 14], ['write', 8], ['writing', 12],
    ['story idea', 18], ['100 story', 20], ['200 story', 20], ['content idea', 16],
  ],
  'Research & Learning': [
    ['how does', 16], ['how do', 12], ['explain', 12], ['explaining', 14],
    ['paper', 10], ['research paper', 20], ['model', 8], ['ai model', 16],
    ['llm', 14], ['compare', 10], ['comparison', 12], ['what is', 12],
    ['psychology', 16], ['psychology hacks', 24], ['study', 8],
    ['breakdown', 14], ['analysis', 10], ['how it works', 20], ['distribution', 8],
  ],
  'Health & Habits': [
    ['hair growth', 28], ['hair care', 26], ['hair', 14], ['moringa', 28],
    ['curry leaves', 26], ['heldee', 22], ['gummies', 18], ['meditation', 22],
    ['frequency', 14], ['yoga', 18], ['habit', 14], ['sleep', 12],
    ['transplant', 22], ['post-transplant', 22], ['height', 10], ['muscles', 10],
    ['brain', 8], ['health', 14], ['health care', 20], ['powder', 10],
    ['routine', 10], ['daily goals', 14], ['wellness', 16],
  ],
  'Design & Media': [
    ['thumbnail', 16], ['poster', 16], ['logo', 16], ['branding', 16],
    ['color palette', 18], ['figma', 20], ['design system', 20], ['ui design', 20],
    ['ux', 14], ['user interface', 18], ['layout', 8], ['typography', 16],
    ['mockup', 14], ['wireframe', 16], ['aesthetic', 12], ['cover', 8],
  ],
  'Other': [],
};
function countPhrase(hay, phrase){
  if(!phrase) return 0;
  const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = hay.match(new RegExp('\\b' + esc + '\\b', 'g'));
  return m ? Math.min(m.length, 3) : 0; // cap: repetition cannot swamp
}
export function classifyText(input = {}){
  const title = String(input.title || '');
  const first = String(input.firstPrompt || input.caption || '');
  const tags = Array.isArray(input.tags) ? input.tags.join(' ') : String(input.tags || '');
  const body = String(input.body || input.text || input.transcript || input.note || '');
  const extra = String(input.extra || '');
  const fields = [
    { text: title, w: 3 }, { text: tags, w: 2.5 }, { text: first, w: 2 },
    { text: body, w: 1 }, { text: extra, w: 1 },
  ];
  const scores = {}; const matched = {};
  for(const [cat, phrases] of Object.entries(RULES)){
    let s = 0; const hits = [];
    for(const [phrase, weight] of phrases){
      for(const f of fields){
        const hay = f.text.toLowerCase();
        const c = countPhrase(hay, phrase);
        if(c){ s += c * weight * f.w; hits.push(phrase); }
      }
    }
    scores[cat] = Math.round(s * 10) / 10;
    matched[cat] = [...new Set(hits)].slice(0, 6);
  }
  // Type bonus: a captured reel is Reels unless the text clearly says otherwise.
  if(input.type === 'reel' || input.type === 'video'){
    scores['Reels & Video Editing'] = Math.round((scores['Reels & Video Editing'] + 8) * 10) / 10;
  }
  if(input.platform === 'instagram' && /reel/.test(String(input.url || ''))){
    scores['Reels & Video Editing'] = Math.round((scores['Reels & Video Editing'] + 6) * 10) / 10;
  }
  const ranked = Object.entries(scores).filter(([c]) => c !== 'Other')
    .sort((a, b) => b[1] - a[1]);
  const [topCat, topScore] = ranked[0] || ['Other', 0];
  const [secondCat, secondScore] = ranked[1] || ['Other', 0];
  const margin = topScore > 0 ? (topScore - secondScore) / topScore : 0;
  // Confidence: absolute strength + margin. <8 points = too thin to force.
  let confidence;
  if(topScore < 8) confidence = Math.round(Math.min(40, topScore * 3));
  else if(margin >= 0.45) confidence = Math.min(95, 62 + Math.round(topScore / 2));
  else if(margin >= 0.25) confidence = Math.min(85, 52 + Math.round(topScore / 3));
  else confidence = Math.min(68, 42 + Math.round(topScore / 3));
  const secondary = (secondScore >= 8 && secondScore >= topScore * 0.55 && secondCat !== topCat)
    ? secondCat : '';
  const category = topScore >= 8 ? topCat : 'Other';
  const reason = category === 'Other'
    ? 'No strong signal — review and pick a category. Top guess: ' + topCat + ' (' + Math.round(topScore) + ' pts).'
    : 'Matched: ' + (matched[topCat] || []).join(', ') +
      (secondary ? ' · Also: ' + secondary + ' (' + (matched[secondary] || []).join(', ') + ')' : '') +
      ' · ' + Math.round(topScore) + ' pts vs ' + secondCat + ' ' + Math.round(secondScore) + ' pts.';
  return { category, secondary, confidence, reason, scores, topScore, secondCategory: secondCat, secondScore, margin, matched };
}
export function classifyChatLike(item){
  return classifyText({
    title: item.title, firstPrompt: item.firstPrompt,
    body: (item.messages || []).map(m => m.text).join('\n') + '\n' + (item.preview || ''),
    tags: item.tags, url: item.url,
  });
}
export function classifyCaptureLike(cap){
  return classifyText({
    title: cap.title, caption: cap.caption, body: (cap.caption || '') + '\n' + (cap.transcript || '') + '\n' + (cap.note || ''),
    tags: cap.tags, url: cap.url, type: cap.type, platform: cap.platform,
  });
}
export function classifyMemoryLike(mem){
  return classifyText({ title: '', body: mem.fact, tags: [] });
}
