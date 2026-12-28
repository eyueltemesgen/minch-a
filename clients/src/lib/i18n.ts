import type { Capability, Language, ModelId } from "@/lib/types";

export type SuggestionIcon = "exam" | "code" | "guide" | "write";

export interface Suggestion {
  icon: SuggestionIcon;
  title: string;
  description: string;
  prompt: string;
}

export interface Dictionary {
  brandTagline: string;
  newChat: string;
  recentChats: string;
  noChats: string;
  settings: string;
  profile: string;
  guest: string;
  clearHistory: string;
  clearHistoryConfirm: string;
  collapseSidebar: string;
  expandSidebar: string;
  openMenu: string;
  close: string;
  greeting: string[];
  subtitle: string;
  placeholder: string;
  send: string;
  stop: string;
  attach: string;
  mic: string;
  copy: string;
  copied: string;
  goodResponse: string;
  badResponse: string;
  feedbackThanks: string;
  thinking: string;
  errorPrefix: string;
  retry: string;
  offline: string;
  you: string;
  assistant: string;
  disclaimer: string;
  capabilities: Record<Capability, string>;
  suggestions: Suggestion[];
  modelDescriptions: Record<ModelId, string>;
  modelSection: string;
  languageSection: string;
  settingsTitle: string;
  sessionLabel: string;
  storageNote: string;
  micUnsupported: string;
  attachUnsupported: string;
  attachTooBig: string;
  attachLimit: string;
  untitled: string;
  stopped: string;
  deleteChat: string;
  newChatTitle: string;
}

const en: Dictionary = {
  brandTagline: "The Gemini of Ethiopia",
  newChat: "New chat",
  recentChats: "Recent chats",
  noChats: "Your conversations will appear here.",
  settings: "Settings",
  profile: "Profile",
  guest: "Guest session",
  clearHistory: "Clear all chats",
  clearHistoryConfirm: "Delete every conversation stored in this browser?",
  collapseSidebar: "Collapse sidebar",
  expandSidebar: "Expand sidebar",
  openMenu: "Open menu",
  close: "Close",
  greeting: ["Hello, Ethiopia"],
  subtitle: "How can I help you today?",
  placeholder: "Ask Minch AI...",
  send: "Send",
  stop: "Stop",
  attach: "Attach a text file",
  mic: "Voice input",
  copy: "Copy",
  copied: "Copied",
  goodResponse: "Good response",
  badResponse: "Bad response",
  feedbackThanks: "Thanks — this helps train Minch.",
  thinking: "Minch is thinking",
  errorPrefix: "Something went wrong.",
  retry: "Try again",
  offline: "You are offline. Minch will answer as soon as the connection returns.",
  you: "You",
  assistant: "Minch AI",
  disclaimer: "Minch AI can make mistakes. Verify important information.",
  capabilities: {
    "deep-research": "Deep Research",
    "live-search": "Live Search",
    canvas: "Canvas Mode",
    "ethiopic-translation": "Ethiopic Translation",
  },
  suggestions: [
    {
      icon: "exam",
      title: "Grade 12 Exam Prep",
      description: "Worked maths and science questions",
      prompt: "Help me prepare for the Grade 12 national exam with a worked maths problem.",
    },
    {
      icon: "code",
      title: "Amharic & Oromo Code",
      description: "Write and debug in local languages",
      prompt: "Write a Python function that counts the vowels in an Amharic word and explain it.",
    },
    {
      icon: "guide",
      title: "Ethiopian Legal & Biz Guide",
      description: "Licences, taxes and contracts",
      prompt: "Explain the steps to register a small business in Ethiopia.",
    },
    {
      icon: "write",
      title: "Creative Writing in Ge'ez",
      description: "Poems and stories in Amharic",
      prompt: "Write a short poem in Amharic about the Blue Nile.",
    },
  ],
  modelDescriptions: {
    "minch-1.0-pro": "Deepest reasoning",
    "minch-1.0-flash": "Fast everyday answers",
    "minch-1.0-voice": "Low-latency, voice-ready",
  },
  modelSection: "Model",
  languageSection: "Language",
  settingsTitle: "Workspace settings",
  sessionLabel: "Session",
  storageNote:
    "Chats stay in this browser. When the backend has Postgres, messages and feedback are mirrored to build future training pairs.",
  micUnsupported: "Voice input is not supported in this browser.",
  attachUnsupported: "Only .txt and .md files can be attached.",
  attachTooBig: "Each attachment must be under 48 KB.",
  attachLimit: "You can attach up to 2 files.",
  untitled: "Untitled chat",
  stopped: "Stopped",
  deleteChat: "Delete chat",
  newChatTitle: "New chat",
};

const am: Dictionary = {
  brandTagline: "የኢትዮጵያ ጌሚኒ",
  newChat: "አዲስ ውይይት",
  recentChats: "የቅርብ ጊዜ ውይይቶች",
  noChats: "ውይይቶችዎ እዚህ ይታያሉ።",
  settings: "ቅንብሮች",
  profile: "መገለጫ",
  guest: "የእንግዳ ክፍለ ጊዜ",
  clearHistory: "ሁሉንም ውይይቶች አጥፋ",
  clearHistoryConfirm: "በዚህ አሳሽ ውስጥ ያሉ ሁሉንም ውይይቶች ማጥፋት ይፈልጋሉ?",
  collapseSidebar: "ጎን አሞሌን ሰብስብ",
  expandSidebar: "ጎን አሞሌን ክፈት",
  openMenu: "ምናሌ ክፈት",
  close: "ዝጋ",
  greeting: ["ሰላም ኢትዮጵያ"],
  subtitle: "ዛሬ በምን ልርዳዎት?",
  placeholder: "ምንጭ AI ይጠይቁ...",
  send: "ላክ",
  stop: "አቁም",
  attach: "ጽሑፍ ፋይል አያዝ",
  mic: "የድምጽ ግብዓት",
  copy: "ቅዳ",
  copied: "ተቀድቷል",
  goodResponse: "ጥሩ መልስ",
  badResponse: "መጥፎ መልስ",
  feedbackThanks: "አመሰግናለሁ — ይህ ምንጭን ለማሰልጠን ይረዳል።",
  thinking: "ምንጭ እያሰበ ነው",
  errorPrefix: "የተፈጠረ ችግር አለ።",
  retry: "እንደገና ሞክር",
  offline: "ከመስመር ውጭ ነዎት። ግንኙነቱ ሲመለስ ምንጭ ይመልስልዎታል።",
  you: "እርስዎ",
  assistant: "ምንጭ AI",
  disclaimer: "ምንጭ AI ስህተት ሊሠራ ይችላል። ወሳኝ መረጃን ያረጋግጡ።",
  capabilities: {
    "deep-research": "ጥልቅ ምርምር",
    "live-search": "ቀጥታ ፍለጋ",
    canvas: "የካንቫስ ሁነታ",
    "ethiopic-translation": "የግዕዝ ትርጉም",
  },
  suggestions: [
    {
      icon: "exam",
      title: "የ12ኛ ክፍል ፈተና ዝግጅት",
      description: "የተፈቱ የሂሳብና ሳይንስ ጥያቄዎች",
      prompt: "ለ12ኛ ክፍል ብሔራዊ ፈተና እንድዘጋጅ የተፈታ የሂሳብ ጥያቄ ስጠኝ።",
    },
    {
      icon: "code",
      title: "በአማርኛና ኦሮሚኛ ኮድ",
      description: "በአገር ቋንቋ ጻፍና አስተካክል",
      prompt: "የአማርኛ ቃል አናባቢዎችን የሚቆጥር የPython ፋንክሽን ጻፍና አብራራ።",
    },
    {
      icon: "guide",
      title: "የኢትዮጵያ ህግና ንግድ መመሪያ",
      description: "ፈቃድ፣ ታክስና ውል",
      prompt: "በኢትዮጵያ አነስተኛ ንግድ ለመመዝገብ የሚያስፈልጉ ደረጃዎችን አብራራ።",
    },
    {
      icon: "write",
      title: "በግዕዝ ስነ-ጽሁፍ",
      description: "ግጥምና ታሪክ በአማርኛ",
      prompt: "ስለ አባይ ወንዝ አጭር ግጥም በአማርኛ ጻፍ።",
    },
  ],
  modelDescriptions: {
    "minch-1.0-pro": "ጥልቅ አስተሳሰብ",
    "minch-1.0-flash": "ፈጣን ዕለታዊ መልስ",
    "minch-1.0-voice": "ለድምጽ የተዘጋጀ ፈጣን",
  },
  modelSection: "ሞዴል",
  languageSection: "ቋንቋ",
  settingsTitle: "የሥራ ቦታ ቅንብሮች",
  sessionLabel: "ክፍለ ጊዜ",
  storageNote:
    "ውይይቶች በዚህ አሳሽ ይቀመጣሉ። በኋላ ለስልጠና ጥንዶች ከPostgres ጋር ይመሳሰላሉ።",
  micUnsupported: "ይህ አሳሽ የድምጽ ግብዓት አይደግፍም።",
  attachUnsupported: "የሚያያዙት .txt እና .md ፋይሎች ብቻ ናቸው።",
  attachTooBig: "እያንዳንዱ ፋይል ከ48 ኪ.ባ በታች መሆን አለበት።",
  attachLimit: "እስከ 2 ፋይሎች ማያያዝ ይችላሉ።",
  untitled: "ያለ ርዕስ ውይይት",
  stopped: "ተቆመ",
  deleteChat: "ውይይቱን አጥፋ",
  newChatTitle: "አዲስ ውይይት",
};

const om: Dictionary = {
  brandTagline: "Gemiinii Itoophiyaa",
  newChat: "Haasawa haaraa",
  recentChats: "Haasawa dhiyeenyaa",
  noChats: "Haasawwiin kee asitti mul'atu.",
  settings: "Qindaa'ina",
  profile: "Profaayilii",
  guest: "Seensa keessummaa",
  clearHistory: "Haasawa hunda haqi",
  clearHistoryConfirm: "Haasawa biraawzarii kana keessa jiru hunda haquu barbaadda?",
  collapseSidebar: "Dirree cinaa xiqqeessi",
  expandSidebar: "Dirree cinaa bani",
  openMenu: "Baafata bani",
  close: "Cufi",
  greeting: ["Akkam Itoophiyaa"],
  subtitle: "Har'a maal si gargaaruu danda'a?",
  placeholder: "Minch AI gaafadhu...",
  send: "Ergi",
  stop: "Dhaabi",
  attach: "Faayilii barreeffamaa maxxansi",
  mic: "Sagalee galchi",
  copy: "Waraabi",
  copied: "Waraabame",
  goodResponse: "Deebii gaarii",
  badResponse: "Deebii gadhee",
  feedbackThanks: "Galatoomi — kun Minch leenjisuuf ni gargaara.",
  thinking: "Minch yaadaa jira",
  errorPrefix: "Dogoggorri uumame.",
  retry: "Irra deebi'ii yaali",
  offline: "Interneetii hin qabdu. Yeroo inni deebi'u Minch deebii kenna.",
  you: "Ati",
  assistant: "Minch AI",
  disclaimer: "Minch AI dogoggoruu danda'a. Odeeffannoo barbaachisaa mirkaneessi.",
  capabilities: {
    "deep-research": "Qorannoo gadi fagoo",
    "live-search": "Barbaacha kallattii",
    canvas: "Haala Canvas",
    "ethiopic-translation": "Hiikkaa Ge'ez",
  },
  suggestions: [
    {
      icon: "exam",
      title: "Qophii Qormaata Kutaa 12",
      description: "Gaaffii herregaa fi saayinsii furmaata qabu",
      prompt:
        "Qormaata biyyooleessa kutaa 12 akkan qophaa'uuf gaaffii herregaa furmaata qabu naaf kenni.",
    },
    {
      icon: "code",
      title: "Koodii Amaariffaa fi Oromoo",
      description: "Afaan naannootiin barreessi, sirreessi",
      prompt:
        "Fankishinii Python jechoota Amaariffaa keessatti dubbachiiftuu lakkaa'u barreessiitii ibsi.",
    },
    {
      icon: "guide",
      title: "Qajeelfama Seeraa fi Daldalaa",
      description: "Hayyama, gibira fi waliigaltee",
      prompt: "Itoophiyaatti daldala xiqqaa galmeessuuf tarkaanfiiwwan barbaachisan ibsi.",
    },
    {
      icon: "write",
      title: "Barreeffama Ogbarruu Ge'ez",
      description: "Walaloo fi seenaa Afaan Amaariffaan",
      prompt: "Waa'ee Laga Abbayyii walaloo gabaabaa Afaan Amaariffaan barreessi.",
    },
  ],
  modelDescriptions: {
    "minch-1.0-pro": "Yaada gadi fagoo",
    "minch-1.0-flash": "Deebii guyyaa saffisaa",
    "minch-1.0-voice": "Sagaleef qophaa'e saffisaa",
  },
  modelSection: "Moodela",
  languageSection: "Afaan",
  settingsTitle: "Qindaa'ina hojii",
  sessionLabel: "Seensa",
  storageNote:
    "Haasawwiin biraawzarii kana keessa qusatama. Yeroo backend Postgres qabaatu, ergaa fi yaada wal simsiifama.",
  micUnsupported: "Biraawzariin kun sagalee hin deggeru.",
  attachUnsupported: "Faayilii .txt fi .md qofa maxxansuu dandeessa.",
  attachTooBig: "Faayilii tokkoon tokkoon 48 KB gadi ta'uu qaba.",
  attachLimit: "Hanga faayilii 2 maxxansuu dandeessa.",
  untitled: "Haasawa mata duree hin qabne",
  stopped: "Dhaabame",
  deleteChat: "Haasawa haqi",
  newChatTitle: "Haasawa haaraa",
};

const ti: Dictionary = {
  brandTagline: "ገሚኒ ኢትዮጵያ",
  newChat: "ሓድሽ ዝርርብ",
  recentChats: "ቀረባ ዝርርባት",
  noChats: "ዝርርባትካ ኣብዚ ይርአ።",
  settings: "ቅጥያታት",
  profile: "መለለዪ",
  guest: "ናይ ጋሻ ክፍለ ግዜ",
  clearHistory: "ኩሉ ዝርርብ ኣጥፍእ",
  clearHistoryConfirm: "ኣብዚ መርበብ ዝተዓቀበ ኩሉ ዝርርብ ከተጥፍእ ትደሊ?",
  collapseSidebar: "ጎናዊ መስርዕ ኣንእ",
  expandSidebar: "ጎናዊ መስርዕ ክፈት",
  openMenu: "ዝርዝር ክፈት",
  close: "ዕጸው",
  greeting: ["ሰላም ኢትዮጵያ"],
  subtitle: "ሎሚ ብኸመይ ክሕግዘካ?",
  placeholder: "ምንጭ AI ሕተት...",
  send: "ስደድ",
  stop: "ደው ኣብል",
  attach: "ጽሑፋዊ ፋይል ኣተሓሕዝ",
  mic: "ድምጺ ኣእቱ",
  copy: "ቅዳሕ",
  copied: "ተቐዲሑ",
  goodResponse: "ጽቡቕ መልሲ",
  badResponse: "ሕማቕ መልሲ",
  feedbackThanks: "ኣመስግነካ — እዚ ምንጭ ንምስልጣን ይሕግዝ።",
  thinking: "ምንጭ ይሓስብ ኣሎ",
  errorPrefix: "ጌጋ ተፈጢሩ።",
  retry: "እንደገና ፈትን",
  offline: "ካብ መስመር ወጻኢ ኢኻ። መስመር ምስ ተመለሰ ምንጭ ክምልሰልካ እዩ።",
  you: "ንስኻ",
  assistant: "ምንጭ AI",
  disclaimer: "ምንጭ AI ጌጋ ክገብር ይኽእል። ኣገደስቲ ሓበሬታ ኣረጋግጽ።",
  capabilities: {
    "deep-research": "ዓሚቕ ምርምር",
    "live-search": "ቀጥታ ፍለጋ",
    canvas: "ኣገባብ ካንቫስ",
    "ethiopic-translation": "ትርጉም ግዕዝ",
  },
  suggestions: [
    {
      icon: "exam",
      title: "ዝግጅቲ ፈተና 12ይ ክፍሊ",
      description: "ዝተፈትሑ ሕቶታት ሕሳብን ሳይንስን",
      prompt: "ን12ይ ክፍሊ ሃገራዊ ፈተና ክዳሎ ዝተፈትሐ ሕቶ ሕሳብ ሃበኒ።",
    },
    {
      icon: "code",
      title: "ኮድ ብኣምሓርኛን ኦሮሞኛን",
      description: "ብኣገር ቋንቋ ጽሓፍን ኣስተኻክልን",
      prompt: "ኣብ ቃል ኣምሓርኛ ዘለዉ ኣናብቢ ዝቘጽር ፋንክሽን Python ጽሓፍን ኣብራህን።",
    },
    {
      icon: "guide",
      title: "መምርሒ ሕግን ንግድን",
      description: "ፍቓድ፣ ቀረጽን ውልን",
      prompt: "ኣብ ኢትዮጵያ ንእሽቶ ንግዲ ንምምዝጋብ ዝድለ ስጉምትታት ኣብራህ።",
    },
    {
      icon: "write",
      title: "ስነ-ጽሑፍ ብግዕዝ",
      description: "ግጥምን ዛንታን ብኣምሓርኛ",
      prompt: "ብዛዕባ ዓባይ ወንዝ ሓጺር ግጥም ብኣምሓርኛ ጽሓፍ።",
    },
  ],
  modelDescriptions: {
    "minch-1.0-pro": "ዓሚቕ ሓሳብ",
    "minch-1.0-flash": "ቅልጡፍ መዓልታዊ መልሲ",
    "minch-1.0-voice": "ንድምጺ ዝተዘጋጀ ቅልጡፍ",
  },
  modelSection: "ሞዴል",
  languageSection: "ቋንቋ",
  settingsTitle: "ቅጥያታት መስርሕ",
  sessionLabel: "ክፍለ ግዜ",
  storageNote:
    "ዝርርባት ኣብዚ መርበብ ይዕቀቡ። ምስ Postgres ድማ ንስልጠና ይመሓላለፉ።",
  micUnsupported: "እዚ መርበብ ድምጺ ኣይድግፍን።",
  attachUnsupported: "ፋይላት .txt ን .md ጥራይ ክትኣትሕዝ ትኽእል።",
  attachTooBig: "ነፍሲ ወከፍ ፋይል ትሕቲ 48 KB ክኸውን ኣለዎ።",
  attachLimit: "ክሳብ 2 ፋይላት ክትኣትሕዝ ትኽእል።",
  untitled: "ዘይሰየመ ዝርርብ",
  stopped: "ተዓጺዩ",
  deleteChat: "ዝርርብ ኣጥፍእ",
  newChatTitle: "ሓድሽ ዝርርብ",
};

const dictionaries: Record<Exclude<Language, "auto">, Dictionary> = { en, am, om, ti };

export function getDictionary(language: Language): Dictionary {
  if (language === "auto") {
    return {
      ...en,
      greeting: ["Hello, Ethiopia", "ሰላም ኢትዮጵያ"],
      subtitle: "How can I help you today? / ዛሬ በምን ልርዳዎት?",
    };
  }
  return dictionaries[language];
}

export const LANGUAGE_OPTIONS: ReadonlyArray<{ id: Language; label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "am", label: "አማርኛ" },
  { id: "om", label: "Afaan Oromoo" },
  { id: "ti", label: "ትግርኛ" },
  { id: "en", label: "English" },
];

export const MODEL_OPTIONS: ReadonlyArray<{ id: ModelId; label: string }> = [
  { id: "minch-1.0-pro", label: "Minch 1.0 Pro" },
  { id: "minch-1.0-flash", label: "Minch 1.0 Flash" },
  { id: "minch-1.0-voice", label: "Minch 1.0 Voice" },
];

export const CAPABILITY_ORDER: ReadonlyArray<Capability> = [
  "deep-research",
  "live-search",
  "canvas",
  "ethiopic-translation",
];
