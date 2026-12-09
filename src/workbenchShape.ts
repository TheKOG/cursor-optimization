export type CacheSymbols = {
  uri: string;
  buffer: string;
  id: string;
  bubble: string;
  header: string;
  workspace: string;
};

export type MenuSite = {
  from: string;
  helper: string;
  shareId: string;
  run: string;
  copyId: string;
};

export type EditorMenuSite = {
  from: string;
  shareId: string;
  icon: string;
  shareWhen: string;
  copyId: string;
  copyWhen: string;
};

export type ShareSendSite = {
  result: string;
  client: string;
  ctor: string;
  conversationId: string;
  title: string;
  visibility: string;
  messages: string;
  plan: string;
};

export type ShareCommandSite = {
  className: string;
  base: string;
  shareId: string;
  decorator: string;
  decorateFn: string;
  register: string;
  accessor: string;
  arg: string;
  service: string;
  resolver: string;
  decorateFrom: string;
  registerFrom: string;
};

export type ForkSite = {
  from: string;
  index: number;
};

const ID = "[\\w$]+";

const MENU_RE = new RegExp(
  `(${ID})\\(\\{id:(${ID}),label:([^,]+),enabled:([^,]+),run:\\(\\)=>(${ID})\\(\\2\\)\\}\\)\\]:\\[\\],\\1\\(\\{id:(${ID}),label:"Copy Request ID"`,
  "g"
);

const EDITOR_RE = new RegExp(
  `\\{command:\\{id:(${ID}),title:"Share Transcript",icon:(${ID})\\.link\\},group:"1_chatTools",order:2,when:([\\s\\S]*?)\\},\\{command:\\{id:(${ID}),title:"Copy Request ID"\\},group:"1_chatTools",order:3,when:([\\s\\S]*?)\\}`,
  "g"
);

const SHARE_HEAD_RE = new RegExp(
  `async shareConversation\\((${ID}),(${ID}),(${ID})\\)\\{if\\(!(${ID})\\(\\)\\)`,
  "g"
);

const SHARE_SEND_RE = new RegExp(
  `(${ID})=await (${ID})\\.shareConversation\\(new (${ID})\\(\\{conversationId:([^,]+),title:(${ID}),visibility:(${ID}),messages:(${ID}),latestPlan:(${ID})\\}\\)\\)`,
  "g"
);

const FORK_RE = new RegExp(`async forkSharedConversation\\((${ID}),(${ID})\\)\\{if\\(!(${ID})\\(\\)\\)`, "g");

const ERROR_RE = new RegExp(
  `function (${ID})\\((${ID})\\)\\{return \\2 instanceof Error&&\\2\\.message==="No content to share"\\?"Failed to share transcript\\. Agent conversation is empty\\.":(${ID})\\(\\2\\)\\?"This chat is too large to share\\. Try sharing a shorter chat\\.":"Failed to share transcript\\. Try again later\\."\\}`,
  "g"
);

export function matchAll(source: string, pattern: RegExp): RegExpMatchArray[] {
  return [...source.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g"))];
}

function refersToShareTranscript(source: string, label: string): boolean {
  if (label.includes('"Share Transcript"')) {
    return true;
  }
  const names = label.match(/[\w$]+/g) ?? [];
  return names.some((name) => source.includes(`${name}="Share Transcript"`));
}

export function findMenuSites(source: string): MenuSite[] {
  return matchAll(source, MENU_RE)
    .filter((match) => refersToShareTranscript(source, match[3]))
    .map((match) => ({
      from: match[0],
      helper: match[1],
      shareId: match[2],
      run: match[5],
      copyId: match[6],
    }));
}

export function cacheMenuInsertion(site: MenuSite): string {
  const item =
    `(()=>{let __n="Session transfer";try{let __fs;try{__fs=require("fs")}catch(e){__fs=process.mainModule.require("fs")}const __p=(process.env.USERPROFILE||process.env.HOME||"")+"/.cursor/share-image-mirror.json";const __j=JSON.parse(__fs.readFileSync(__p,"utf8"));if(__j.language==="en")__n="Session transfer"}catch{if(globalThis.__cursorShareTrimLang==="en")__n="Session transfer"}return ${site.helper}({id:"composer.cacheTranscript",label:"Cache Transcript ("+__n+")",enabled:!0,run:()=>${site.run}("composer.cacheTranscript")})})()`;
  const marker = "]:[],";
  const at = site.from.indexOf(marker);
  return `${site.from.slice(0, at + marker.length)}${item},${site.from.slice(at + marker.length)}`;
}

function shareTitleMatches(source: string, title: string, titleName: string | undefined): boolean {
  return title === '"Share Transcript"' || (!!titleName && source.includes(`${titleName}="Share Transcript"`));
}

function endOfMenuItem(source: string, whenStart: number): number {
  let depth = 0;
  let quote = "";
  for (let index = whenStart; index < Math.min(source.length, whenStart + 4000); index += 1) {
    const char = source[index];
    if (quote) {
      if (char === "\\") {
        index += 1;
        continue;
      }
      if (char === quote) {
        quote = "";
      }
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
    } else if (char === "}" && depth === 0) {
      return index;
    }
  }
  return -1;
}

export function findEditorMenus(source: string): EditorMenuSite[] {
  const legacy = matchAll(source, EDITOR_RE).map((match) => ({
    from: match[0],
    shareId: match[1],
    icon: match[2],
    shareWhen: match[3],
    copyId: match[4],
    copyWhen: match[5],
  }));
  if (legacy.length) {
    return legacy;
  }
  const startRe = new RegExp(
    `\\{command:\\{id:(${ID}),title:("Share Transcript"|(${ID})),icon:(${ID})\\.link\\},group:"1_chatTools",order:2,when:`,
    "g"
  );
  const sites: EditorMenuSite[] = [];
  for (const match of source.matchAll(startRe)) {
    if (!shareTitleMatches(source, match[2], match[3])) {
      continue;
    }
    const whenStart = (match.index ?? 0) + match[0].length;
    const end = endOfMenuItem(source, whenStart);
    if (end < 0 || source[end + 1] !== ",") {
      continue;
    }
    const when = source.slice(whenStart, end);
    sites.push({
      from: source.slice(match.index ?? 0, end + 2),
      shareId: match[1],
      icon: match[4],
      shareWhen: when,
      copyId: "",
      copyWhen: when,
    });
  }
  return sites;
}

export function findShareHeads(source: string): Array<{ guard: string; from: string }> {
  return matchAll(source, SHARE_HEAD_RE).map((match) => ({
    guard: match[4],
    from: match[0],
  }));
}

export function findShareSends(source: string): ShareSendSite[] {
  return matchAll(source, SHARE_SEND_RE).map((match) => ({
    result: match[1],
    client: match[2],
    ctor: match[3],
    conversationId: match[4],
    title: match[5],
    visibility: match[6],
    messages: match[7],
    plan: match[8],
  }));
}

export function findForkSites(source: string): ForkSite[] {
  return matchAll(source, FORK_RE).map((match) => ({
    from: match[0],
    index: match.index ?? 0,
  }));
}

export function findShareErrors(source: string): Array<{ name: string; param: string; tooBig: string; from: string }> {
  return matchAll(source, ERROR_RE).map((match) => ({
    name: match[1],
    param: match[2],
    tooBig: match[3],
    from: match[0],
  }));
}

function discoverUriName(source: string): string | undefined {
  const direct = source.match(new RegExp(`folderUri:(${ID})\\.file\\(`));
  if (direct) {
    return direct[1];
  }
  const joins = new Map<string, number>();
  const files = new Map<string, number>();
  for (const match of source.matchAll(new RegExp(`(${ID})\\.joinPath\\(`, "g"))) {
    joins.set(match[1], (joins.get(match[1]) ?? 0) + 1);
  }
  for (const match of source.matchAll(new RegExp(`(${ID})\\.file\\(`, "g"))) {
    files.set(match[1], (files.get(match[1]) ?? 0) + 1);
  }
  const ranked = [...joins.entries()]
    .filter(([name, count]) => count > 0 && (files.get(name) ?? 0) > 0)
    .map(([name, count]) => ({ name, joins: count, files: files.get(name) ?? 0, score: count + (files.get(name) ?? 0) }))
    .sort((left, right) => right.score - left.score);
  const winner = ranked[0];
  if (!winner) {
    return undefined;
  }
  const runnerUp = ranked[1];
  if (winner.joins >= 10 || !runnerUp || winner.score >= runnerUp.score * 3) {
    return winner.name;
  }
  return undefined;
}

export function discoverSymbols(source: string, forkIndex: number): CacheSymbols | undefined {
  const forkBody = source.slice(forkIndex, forkIndex + 4000);
  const id = forkBody.match(new RegExp(`=(${ID})\\(\\);const ${ID}=this\\.modelConfigService\\.getModelConfig\\("composer"\\)`));
  const header = forkBody.match(new RegExp(`\\{\\.\\.\\.(${ID})\\(${ID},${ID}\\),name:`));
  const workspace = forkBody.match(new RegExp(`workspaceIdentifier:(${ID})\\(this\\.workspaceContextService`));
  const bubble = forkBody.match(new RegExp(`\\{\\.\\.\\.(${ID})\\(\\),type:`));
  const uri = discoverUriName(source);
  const buffer = source.match(new RegExp(`bufferOrReadableOrStream:(${ID})\\.fromString\\(`));
  if (!id || !header || !workspace || !bubble || !uri || !buffer) {
    return undefined;
  }
  return {
    uri,
    buffer: buffer[1],
    id: id[1],
    bubble: bubble[1],
    header: header[1],
    workspace: workspace[1],
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findShareCommand(source: string): ShareCommandSite | undefined {
  const classes = matchAll(
    source,
    new RegExp(
      `var (${ID})=class extends (${ID})\\{constructor\\(\\)\\{super\\(\\{id:(${ID}),title:\\{value:("Share Transcript"|(${ID})),original:\\4`,
      "g"
    )
  ).filter((match) => match[4] === '"Share Transcript"' || source.includes(`${match[5]}="Share Transcript"`));
  if (classes.length !== 1) {
    return undefined;
  }
  const className = classes[0][1];
  const base = classes[0][2];
  const shareId = classes[0][3];
  const classAt = classes[0].index ?? 0;
  const decorateRe = new RegExp(
    `(${ID})\\(\\[(${ID})\\(${escapeRegExp(shareId)}\\)\\],${escapeRegExp(className)}\\.prototype,"run",null\\)`
  );
  const decorate = source.match(decorateRe);
  if (!decorate || decorate.index == null || decorate.index < classAt) {
    return undefined;
  }
  const runAt = source.indexOf("async run(", classAt);
  if (runAt < 0 || runAt > decorate.index) {
    return undefined;
  }
  const run = source.slice(runAt, runAt + 80).match(new RegExp(`^async run\\((${ID}),(${ID})\\)\\{`));
  if (!run) {
    return undefined;
  }
  const accessor = run[1];
  const arg = run[2];
  const body = source.slice(runAt, decorate.index);
  const resolver = body.match(
    new RegExp(
      `(${ID})\\(${escapeRegExp(accessor)},typeof ${escapeRegExp(arg)}=="string"\\?${escapeRegExp(arg)}:void 0\\)`
    )
  );
  if (!resolver) {
    return undefined;
  }
  let service: string | undefined;
  for (const got of body.matchAll(
    new RegExp(`const (${ID})=${escapeRegExp(accessor)}\\.get\\((${ID})\\)`, "g")
  )) {
    if (body.includes(`${got[1]}.shareConversation`)) {
      service = got[2];
      break;
    }
  }
  if (!service) {
    return undefined;
  }
  const calls = matchAll(
    source,
    new RegExp(`(?:^|[^\\w$])(${ID})\\(${escapeRegExp(className)}\\)`, "g")
  );
  const registers = [...new Set(calls.map((match) => match[1]))];
  if (registers.length !== 1) {
    return undefined;
  }
  const registerFrom = `${registers[0]}(${className})`;
  if (countOf(source, registerFrom) !== 1 || countOf(source, decorate[0]) !== 1) {
    return undefined;
  }
  return {
    className,
    base,
    shareId,
    decorator: decorate[2],
    decorateFn: decorate[1],
    register: registers[0],
    accessor,
    arg,
    service,
    resolver: resolver[1],
    decorateFrom: decorate[0],
    registerFrom,
  };
}

export function shareCommandBlock(site: ShareCommandSite): string {
  const decorate = (id: string) =>
    `${site.decorateFn}([${site.decorator}("${id}")],`;
  return `var __ShareTrimCacheCommand=class extends ${site.base}{constructor(){super({id:"composer.cacheTranscript",title:{value:"Cache Transcript",original:"Cache Transcript"},f1:!1})}async run(${site.accessor},${site.arg}){const __m=${site.resolver}(${site.accessor},typeof ${site.arg}=="string"?${site.arg}:void 0);const __id=__m&&__m.success&&typeof __m.composerId=="string"?__m.composerId:typeof ${site.arg}=="string"?${site.arg}:void 0;if(!__id)return;await ${site.accessor}.get(${site.service}).cacheTranscript(__id)}};${decorate("composer.cacheTranscript")}__ShareTrimCacheCommand.prototype,"run",null);var __ShareTrimForkCommand=class extends ${site.base}{constructor(){super({id:"shareImageMirror.forkCache",title:{value:"Fork Cached Transcript",original:"Fork Cached Transcript"},f1:!1})}async run(${site.accessor},${site.arg}){if(typeof ${site.arg}!="string"||!${site.arg})return;await ${site.accessor}.get(${site.service}).forkCachedTranscript(${site.arg})}};${decorate("shareImageMirror.forkCache")}__ShareTrimForkCommand.prototype,"run",null);`;
}

function countOf(source: string, needle: string): number {
  let count = 0;
  let index = 0;
  while ((index = source.indexOf(needle, index)) !== -1) {
    count += 1;
    index += needle.length;
  }
  return count;
}
