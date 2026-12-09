"use strict";

const assert = require("assert");
const { shareTooBig, shareWithinLimit, shrinkMessages } = require("../out/shareTrim");
const { applyEditorTitleCachePatch, applyGlassShareCachePatch, applyImagePathPatch, applyShareCachePatch, applyShareErrorPatch, applyShareTrimPatch, buildShareTrimRuntime, SHARE_ERROR_MARKER, SHARE_TRIM_MARKER } = require("../out/sharePatch");
const { CACHE_READ_BYTES, CACHE_READ_BYTES_OLD } = require("../out/cacheWorkbench");

function limitError() {
  const err = new Error("Error");
  err.details = [{ details: { detail: "Share exceeds content limits.", title: "Bad Request" } }];
  return err;
}

async function testKeepsLongestSuffix() {
  const messages = Array.from({ length: 40 }, (_, index) => ({ weight: 1, index }));
  const created = [];
  const deleted = [];
  const result = await shareWithinLimit({
    messages,
    title: "chat",
    minAttempts: 8,
    maxAttempts: 20,
    async send(slice, title, includePlan) {
      const weight = slice.reduce((sum, message) => sum + message.weight, 0) + (includePlan ? 1000 : 0);
      if (weight > 30) {
        throw limitError();
      }
      const shareId = `s${created.length}-${slice.length}`;
      created.push({ shareId, title, includePlan, length: slice.length });
      return { shareId, shareUrl: "https://cursor.com/s/x", redactions: 0 };
    },
    async deleteShare(shareId) {
      deleted.push(shareId);
    },
  });
  assert.strictEqual(result.shareId, created[created.length - 1].shareId);
  assert.strictEqual(result.attempt, 3);
  assert.strictEqual(result.messageCount, 30);
  assert.strictEqual(result.messageTotal, 40);
  assert.strictEqual(created[created.length - 1].length, 30);
  assert.strictEqual(created[created.length - 1].includePlan, false);
  assert.ok(deleted.length >= 1);
  assert.ok(deleted.every((id) => id !== result.shareId));
  assert.ok(created.every((item) => item.includePlan === false));
}

async function testKeepsImagesFromTrimmedMessages() {
  const messages = [
    { type: 1, text: "old", images: ["shot"] },
    { type: 1, text: "a" },
    { type: 1, text: "b" },
    { type: 1, text: "c" },
    { type: 1, text: "d" },
    { type: 1, text: "e" },
  ];
  const result = await shareWithinLimit({
    messages,
    title: "pics",
    minAttempts: 10,
    maxAttempts: 20,
    async send(slice) {
      if (slice.length > 3) {
        throw limitError();
      }
      const images = slice.reduce((sum, message) => sum + (message.images?.length || 0), 0);
      return { shareId: `n${slice.length}-i${images}`, shareUrl: "u", redactions: 0 };
    },
  });
  assert.strictEqual(result.shareId, "n3-i1");
  assert.strictEqual(result.imageCount, 1);
}

async function testMaxAttemptsStopsTheSearch() {
  let calls = 0;
  const messages = Array.from({ length: 8 }, () => ({ weight: 1 }));
  const result = await shareWithinLimit({
    messages,
    title: "cap",
    maxAttempts: 3,
    async send(slice) {
      calls += 1;
      if (slice.length > 4) {
        throw limitError();
      }
      return { shareId: `len-${slice.length}`, shareUrl: "u", redactions: 0 };
    },
  });
  assert.strictEqual(calls, 3);
  assert.strictEqual(result.attempt, 2);
  assert.strictEqual(result.messageCount, 4);
}

async function testMinAttemptsKeepsSearching() {
  let calls = 0;
  const messages = Array.from({ length: 16 }, () => ({ weight: 1 }));
  const result = await shareWithinLimit({
    messages,
    title: "floor",
    minAttempts: 6,
    maxAttempts: 10,
    async send(slice) {
      calls += 1;
      if (slice.length > 4) {
        throw limitError();
      }
      return { shareId: `len-${slice.length}`, shareUrl: "u", redactions: 0 };
    },
  });
  assert.strictEqual(calls, 5);
  assert.strictEqual(result.messageCount, 4);
}

async function testMinStopsOnceASuccessExists() {
  const messages = Array.from({ length: 8 }, () => ({ weight: 1 }));
  async function run(minAttempts) {
    let calls = 0;
    const result = await shareWithinLimit({
      messages,
      title: "floor",
      minAttempts,
      maxAttempts: 10,
      async send(slice) {
        calls += 1;
        if (slice.length > 6) {
          throw limitError();
        }
        return { shareId: `len-${slice.length}`, shareUrl: "u", redactions: 0 };
      },
    });
    return { result, calls };
  }
  const early = await run(1);
  const later = await run(5);
  assert.strictEqual(early.calls, 2);
  assert.strictEqual(early.result.messageCount, 4);
  assert.strictEqual(later.calls, 4);
  assert.strictEqual(later.result.messageCount, 6);
}

async function testMaxStopsWithoutSuccess() {
  let calls = 0;
  await assert.rejects(
    () =>
      shareWithinLimit({
        messages: Array.from({ length: 4 }, () => ({ text: "x".repeat(5000) })),
        title: "never",
        minAttempts: 1,
        maxAttempts: 2,
        async send() {
          calls += 1;
          throw limitError();
        },
      }),
    (error) => shareTooBig(error)
  );
  assert.strictEqual(calls, 2);
}

async function testPlanSwitchAppliesToEveryRound() {
  async function run(includePlan) {
    const plans = [];
    const lengths = [];
    await shareWithinLimit({
      messages: Array.from({ length: 8 }, () => ({ weight: 1 })),
      title: "plan",
      includePlan,
      minAttempts: 1,
      maxAttempts: 4,
      async send(slice, _title, plan) {
        plans.push(plan);
        lengths.push(slice.length);
        if (slice.length > 4) {
          throw limitError();
        }
        return { shareId: "ok", shareUrl: "u", redactions: 0 };
      },
    });
    return { plans, lengths };
  }
  const on = await run(true);
  const off = await run(false);
  assert.deepStrictEqual(on.plans, [true, true]);
  assert.deepStrictEqual(on.lengths, [8, 4]);
  assert.deepStrictEqual(off.plans, [false, false]);
  assert.deepStrictEqual(off.lengths, [8, 4]);
}

async function testUnchangedWhenItFits() {
  const messages = [{ weight: 1 }, { weight: 1 }];
  let calls = 0;
  const result = await shareWithinLimit({
    messages,
    title: "short",
    async send(slice, title, includePlan) {
      calls += 1;
      assert.strictEqual(slice.length, 2);
      assert.strictEqual(title, "short");
      assert.strictEqual(includePlan, false);
      return { shareId: "full", shareUrl: "u", redactions: 1 };
    },
  });
  assert.strictEqual(calls, 1);
  assert.strictEqual(result.shareId, "full");
  assert.strictEqual(result.redactions, 1);
  assert.strictEqual(result.attempt, 1);
  assert.strictEqual(result.messageCount, 2);
  assert.strictEqual(result.messageTotal, 2);
}

async function testTrimCanBeTurnedOff() {
  let calls = 0;
  await assert.rejects(
    () =>
      shareWithinLimit({
        messages: [{ weight: 1 }, { weight: 1 }, { weight: 1 }],
        title: "full",
        trim: false,
        async send() {
          calls += 1;
          throw limitError();
        },
      }),
    (error) => shareTooBig(error)
  );
  assert.strictEqual(calls, 1);
}

async function testOtherErrorsPropagate() {
  await assert.rejects(
    () =>
      shareWithinLimit({
        messages: [{ weight: 1 }],
        title: "x",
        async send() {
          throw new Error("not logged in");
        },
      }),
    /not logged in/
  );
}

async function testTruncatesASingleOversizedMessage() {
  const messages = [
    {
      text: "a".repeat(10000),
      images: [1, 2, 3],
      bytes: new Uint8Array([1, 2, 3, 4]),
    },
  ];
  const result = await shareWithinLimit({
    messages,
    title: "one",
    async send(slice) {
      const message = slice[0];
      if (message.text.length > 2500 || message.images.length > 0 || message.bytes.byteLength > 0) {
        throw limitError();
      }
      assert.ok(message.text.endsWith("...[truncated]"));
      return { shareId: "cut", shareUrl: "u", redactions: 0 };
    },
  });
  assert.strictEqual(result.shareId, "cut");
}

function testShrinkDropsImagesAndBytes() {
  const [message] = shrinkMessages(
    [{ text: "hello", images: ["x"], bytes: new Uint8Array([9]), note: "abcdef" }],
    5
  );
  assert.strictEqual(message.text, "hello");
  assert.deepStrictEqual(message.images, ["x"]);
  assert.strictEqual(message.bytes.byteLength, 0);
  assert.ok(message.note.startsWith("abcd"));
  assert.ok(message.note.includes("[truncated]"));
}

function testTooBigDetector() {
  assert.strictEqual(shareTooBig(limitError()), true);
  assert.strictEqual(shareTooBig(new Error("nope")), false);
  const debug = new Error("Error");
  debug.details = [{ debug: { details: { detail: "Share exceeds content limits." } } }];
  assert.strictEqual(shareTooBig(debug), true);
}

function testPatchRoundTrip() {
  const anchor = "async shareConversation(e,t,n){if(!UQe())";
  const send =
    "c=await o.shareConversation(new IWs({conversationId:e.data.composerId,title:t,visibility:n,messages:s,latestPlan:a}));return{shareId:c.shareId,shareUrl:c.shareUrl,redactions:c.redactions||0}";
  const source = `prefix ${anchor}throw new Error("x");const s=1,o=2,${send}}async deleteSharedConversation`;
  const first = applyShareTrimPatch(source);
  assert.strictEqual(first.status, "inserted");
  assert.ok(first.source.includes(SHARE_TRIM_MARKER));
  assert.ok(first.source.includes("if(!globalThis.__cursorShareTrimV1)"));
  assert.ok(!first.source.includes(`${SHARE_TRIM_MARKER}globalThis`));
  assert.ok(!first.source.includes(send));
  assert.strictEqual(applyShareTrimPatch(first.source).status, "already");
  assert.strictEqual(applyShareTrimPatch("no share here").status, "missing-anchor");

  const runtime = buildShareTrimRuntime();
  const loaded = new Function(`return ${runtime};`)();
  assert.strictEqual(typeof loaded, "function");

  const imageFrom = "function Z7f(e,t,n,i={}){const r=we.file(e.path),";
  const image = applyImagePathPatch(`head ${imageFrom} tail`);
  assert.strictEqual(image.status, "inserted");
  assert.ok(image.source.includes('we.file(__p)'));
  assert.strictEqual(applyImagePathPatch(image.source).status, "already");

  const errorFrom =
    'function nv_(e){return e instanceof Error&&e.message==="No content to share"?"Failed to share transcript. Agent conversation is empty.":tv_(e)?"This chat is too large to share. Try sharing a shorter chat.":"Failed to share transcript. Try again later."}';
  const errorPatch = applyShareErrorPatch(`head ${errorFrom} tail`);
  assert.strictEqual(errorPatch.status, "inserted");
  assert.ok(errorPatch.source.includes(SHARE_ERROR_MARKER));
  assert.ok(errorPatch.source.includes("__prefix+__why"));
  assert.strictEqual(applyShareErrorPatch(errorPatch.source).status, "already");
  const showReason = new Function(
    "e",
    "function tv_(){return false;}" +
      errorPatch.source.slice(errorPatch.source.indexOf("function nv_"), errorPatch.source.indexOf(SHARE_ERROR_MARKER)) +
      "return nv_(e);"
  );
  assert.strictEqual(
    showReason({ rawMessage: "You have reached the daily limit of shares. Please try again tomorrow.", message: "[unauthenticated] limit" }),
    "分享失败：You have reached the daily limit of shares. Please try again tomorrow."
  );
  globalThis.__cursorShareTrimLang = "en";
  assert.strictEqual(
    showReason({ rawMessage: "You have reached the daily limit of shares. Please try again tomorrow." }),
    "Share failed: You have reached the daily limit of shares. Please try again tomorrow."
  );
  delete globalThis.__cursorShareTrimLang;

  const v32118From =
    'function iv_(e){return e instanceof Error&&e.message==="No content to share"?"Failed to share transcript. Agent conversation is empty.":nv_(e)?"This chat is too large to share. Try sharing a shorter chat.":"Failed to share transcript. Try again later."}';
  const v32118 = applyShareErrorPatch(`head ${v32118From} tail`);
  assert.strictEqual(v32118.status, "inserted");
  assert.ok(v32118.source.includes("function iv_(e){const __why="));
  assert.ok(v32118.source.includes("nv_(e)?"));
}

function testCachePatch() {
  const source = [
    's?[Kd({id:I5t,label:"Share Transcript",enabled:!0,run:()=>c(I5t)})]:[],Kd({id:A5t,label:"Copy Request ID"',
    "async forkSharedConversation(e,t){if(!UQe())",
    "$e(gWh),$e(fWh),$e(vWh),$e(bWh);var EWh=class",
  ].join("\n");
  const first = applyShareCachePatch(source);
  assert.strictEqual(first.status, "inserted");
  assert.ok(first.source.includes("/*share-cache-1*/"));
  assert.ok(first.source.includes('label:"Cache Transcript ("+__n+")"'));
  assert.ok(first.source.includes('__n="Session transfer"'));
  assert.ok(first.source.includes('label:"Cache Transcript ("+__n+")"'));
  assert.ok(first.source.includes("shareImageMirror.forkCache"));
  assert.ok(first.source.includes("$e(__ShareTrimCacheCommand)"));
  assert.ok(first.source.includes("$e(__ShareTrimForkCommand)"));
  assert.ok(first.source.includes("context.selectedImages"));
  assert.ok(first.source.includes("fs.existsSync(p)"));
  assert.ok(first.source.includes('__zh?"正在缓存…":"Caching…"'));
  assert.ok(first.source.includes('__zh?"正在 Fork…":"Forking…"'));
  assert.ok(first.source.includes("this.__shareTrimBusyHandle"));
  assert.ok(first.source.includes("showProgress:!0"));
  assert.strictEqual(applyShareCachePatch(first.source).status, "already");
  const oldName = first.source.replaceAll("Session transfer", "Cursor Optimization");
  const renamed = applyShareCachePatch(oldName);
  assert.strictEqual(renamed.status, "inserted");
  assert.ok(renamed.source.includes('__n="Session transfer"'));
  assert.ok(!renamed.source.includes("Cursor Optimization"));
  const stale = first.source.replace(CACHE_READ_BYTES, CACHE_READ_BYTES_OLD);
  assert.ok(stale.includes("const attempts=[we.file(imagePath)]"));
  const upgraded = applyShareCachePatch(stale);
  assert.strictEqual(upgraded.status, "inserted");
  assert.ok(upgraded.source.includes("fs.existsSync(p)"));
  assert.ok(!upgraded.source.includes("const attempts=[we.file(imagePath)]"));
  const noBusy = first.source.replaceAll("__shareTrimBusyHandle", "__removedBusy");
  assert.ok(!noBusy.includes("this.__shareTrimBusyHandle"));
  const busyUpgrade = applyShareCachePatch(noBusy);
  assert.strictEqual(busyUpgrade.status, "inserted");
  assert.ok(busyUpgrade.source.includes("this.__shareTrimBusyHandle"));
  assert.ok(busyUpgrade.source.includes('__zh?"正在缓存…":"Caching…"'));
  assert.strictEqual(applyShareCachePatch("nope").status, "missing-anchor");
  const methodsStart = first.source.indexOf("async __shareTrimLang()");
  const methodsEnd = first.source.indexOf("async forkSharedConversation(e,t){if(!UQe())");
  new Function(`class __CacheCheck {${first.source.slice(methodsStart, methodsEnd)}}`);
  const menuStart = first.source.indexOf("(()=>{let __n=");
  const menuEnd = first.source.indexOf(',Kd({id:A5t,label:"Copy Request ID"');
  new Function(`return ${first.source.slice(menuStart, menuEnd)};`);
  const registerStart = first.source.indexOf("var __ShareTrimCacheCommand");
  const registerEnd = first.source.indexOf("var EWh=class");
  new Function(first.source.slice(registerStart, registerEnd));

  const v32118 = [
    's?[Kd({id:I5t,label:"Share Transcript",enabled:!0,run:()=>c(I5t)})]:[],Kd({id:A5t,label:"Copy Request ID"',
    "async forkSharedConversation(e,t){if(!UQe())",
    "$e(fWh),$e(vWh),$e(bWh),$e(_Wh);var xWh=class",
  ].join("\n");
  const patched32118 = applyShareCachePatch(v32118);
  assert.strictEqual(patched32118.status, "inserted");
  assert.ok(patched32118.source.includes("$e(__ShareTrimForkCommand)"));
  assert.ok(patched32118.source.includes("var xWh=class"));
  assert.ok(!patched32118.source.includes("$e(fWh),$e(vWh),$e(bWh),$e(_Wh);var xWh=class"));
}

function testGlassCachePatch() {
  const source = [
    'tg({id:xbn,label:"Export Transcript",enabled:!0,run:()=>l(xbn)}),...s?[tg({id:s8t,label:"Share Transcript",enabled:!0,run:()=>l(s8t)})]:[],tg({id:Ibn,label:"Copy Request ID"',
    "async forkSharedConversation(t,e){if(!DOe())",
    '__decorate([zo(ppa)],a_v.prototype,"run",null),Lt(Zbv),Lt(Qbv),Lt(Jbv),Lt(e_v);var l_v=class',
  ].join("\n");
  const first = applyGlassShareCachePatch(source);
  assert.strictEqual(first.status, "inserted");
  assert.ok(first.source.includes("Cache Transcript ("));
  assert.ok(first.source.includes("Ze.joinPath"));
  assert.ok(!first.source.includes("we.joinPath"));
  assert.ok(first.source.includes("t.get(tp).forkCachedTranscript"));
  assert.ok(first.source.includes('__zh?"正在 Fork…":"Forking…"'));
  assert.ok(first.source.includes("this.__shareTrimBusyHandle"));
  assert.strictEqual(applyGlassShareCachePatch(first.source).status, "already");
  const methodsStart = first.source.indexOf("async __shareTrimLang()");
  const methodsEnd = first.source.indexOf("async forkSharedConversation(t,e){if(!DOe())");
  new Function(`class __GlassCache {${first.source.slice(methodsStart, methodsEnd)}}`);

  const v32118 = [
    'tg({id:xbn,label:"Export Transcript",enabled:!0,run:()=>l(xbn)}),...s?[tg({id:s8t,label:"Share Transcript",enabled:!0,run:()=>l(s8t)})]:[],tg({id:Ibn,label:"Copy Request ID"',
    "async forkSharedConversation(t,e){if(!DOe())",
    '__decorate([zo(ppa)],l_v.prototype,"run",null),Lt(Qbv),Lt(Jbv),Lt(e_v),Lt(t_v);var c_v=class',
  ].join("\n");
  const patched32118 = applyGlassShareCachePatch(v32118);
  assert.strictEqual(patched32118.status, "inserted");
  assert.ok(patched32118.source.includes("Lt(__ShareTrimForkCommand)"));
  assert.ok(patched32118.source.includes("var c_v=class"));
}

function testEditorTitleCachePatch() {
  const desktop =
    '{command:{id:I5t,title:"Share Transcript",icon:Re.link},group:"1_chatTools",order:2,when:ce.and(nu.Scheme.isEqualTo(dt.composer),uHt)},{command:{id:WMs,title:"Copy Request ID"},group:"1_chatTools",order:3,when:nu.Scheme.isEqualTo(dt.composer)}';
  const glass =
    '{command:{id:s8t,title:"Share Transcript",icon:vt.link},group:"1_chatTools",order:2,when:ut.and(hh.Scheme.isEqualTo(Pt.composer),I7t)},{command:{id:mpa,title:"Copy Request ID"},group:"1_chatTools",order:3,when:hh.Scheme.isEqualTo(Pt.composer)}';
  const desktopPatch = applyEditorTitleCachePatch(desktop);
  assert.strictEqual(desktopPatch.status, "inserted");
  assert.ok(desktopPatch.source.includes('id:"composer.cacheTranscript"'));
  assert.ok(desktopPatch.source.includes("order:2.5"));
  new Function(`return [${desktopPatch.source}];`);
  assert.strictEqual(applyEditorTitleCachePatch(desktopPatch.source).status, "already");
  const glassPatch = applyEditorTitleCachePatch(glass);
  assert.strictEqual(glassPatch.status, "inserted");
  new Function(`return [${glassPatch.source}];`);
  assert.strictEqual(applyEditorTitleCachePatch("nope").status, "missing-anchor");
}

function testRenamedBundle() {
  const source = [
    'Qx({id:aa,label:"Share Transcript",enabled:!0,run:()=>go(aa)})]:[],Qx({id:bb,label:"Copy Request ID"',
    'async forkSharedConversation(x,y){if(!Gate()){return}n=Id();const o=this.modelConfigService.getModelConfig("composer"),a={...Hdr(o,n),name:`t`,workspaceIdentifier:Ws(this.workspaceContextService.getWorkspace())},c=s.messages.map(u=>({...Bub(),type:u.type}))',
    "folderUri:Uri.file(u)",
    "bufferOrReadableOrStream:Buf.fromString(A)",
    'var ShareCmd=class extends Act{constructor(){super({id:aa,title:{value:"Share Transcript",original:"Share Transcript"},f1:!1})}async run(acc,arg){const svc=acc.get(Svc);const hit=Resolve(acc,typeof arg=="string"?arg:void 0);await svc.shareConversation(1)}};__decorate([Dec(aa)],ShareCmd.prototype,"run",null);Reg(ShareCmd);',
    '{command:{id:aa,title:"Share Transcript",icon:Ico.link},group:"1_chatTools",order:2,when:When.share},{command:{id:cc,title:"Copy Request ID"},group:"1_chatTools",order:3,when:When.copy}',
    'async shareConversation(a,b,c){if(!Gate())throw new Error("x");r=await client.shareConversation(new Msg({conversationId:a.data.composerId,title:b,visibility:c,messages:list,latestPlan:plan}));return{shareId:r.shareId}',
    'function qx_(err){return err instanceof Error&&err.message==="No content to share"?"Failed to share transcript. Agent conversation is empty.":zz_(err)?"This chat is too large to share. Try sharing a shorter chat.":"Failed to share transcript. Try again later."}',
  ].join("\n");

  const trim = applyShareTrimPatch(source);
  assert.strictEqual(trim.status, "inserted", trim.detail);
  assert.ok(trim.source.includes("if(!Gate())"));
  assert.ok(trim.source.includes("new Msg({conversationId:a.data.composerId,title:title,visibility:c,messages:msgs,latestPlan:includePlan?plan:void 0})"));
  assert.ok(!trim.source.includes("latestPlan:plan})"));

  const error = applyShareErrorPatch(trim.source);
  assert.strictEqual(error.status, "inserted", error.detail);
  assert.ok(error.source.includes("function qx_(err){const __why=err&&"));
  assert.ok(error.source.includes("zz_(err)?"));

  const cache = applyShareCachePatch(source);
  assert.strictEqual(cache.status, "inserted", cache.detail);
  assert.ok(cache.source.includes("Uri.joinPath"));
  assert.ok(cache.source.includes("Buf.fromString"));
  assert.ok(cache.source.includes("Id()"));
  assert.ok(cache.source.includes("Hdr("));
  assert.ok(cache.source.includes("Ws("));
  assert.ok(cache.source.includes("Bub()"));
  assert.ok(!cache.source.includes("we.joinPath"));
  assert.ok(cache.source.includes("Reg(__ShareTrimForkCommand)"));
  assert.ok(cache.source.includes("acc.get(Svc).cacheTranscript"));
  assert.ok(cache.source.includes("Resolve(acc,typeof arg==\"string\"?arg:void 0)"));
  const methodsStart = cache.source.indexOf("async __shareTrimLang()");
  const methodsEnd = cache.source.indexOf("async forkSharedConversation(x,y){if(!Gate())");
  new Function(`class __RenamedCache {${cache.source.slice(methodsStart, methodsEnd)}}`);

  const editor = applyEditorTitleCachePatch(source);
  assert.strictEqual(editor.status, "inserted", editor.detail);
  assert.ok(editor.source.includes("order:2.5,when:When.copy"));
  assert.ok(editor.source.includes('icon:Ico.link'));
}

function testCursor32412Shape() {
  const desktop = [
    'lh({id:H8t,label:"Share Transcript",enabled:!0,run:()=>c(H8t)})]:[],lh({id:W8t,label:"Copy Request ID"',
    'async forkSharedConversation(e,t){if(!sit()){return}n=zn();const o=this.modelConfigService.getModelConfig("composer"),a={...O5(o,n),name:`t`,workspaceIdentifier:pS(this.workspaceContextService.getWorkspace())},c=s.messages.map(u=>({...Af(),type:u.type}))',
    "folderUri:Ee.file(h)",
    "bufferOrReadableOrStream:wi.fromString(A)",
    'var YBp=class extends pt{constructor(){super({id:H8t,title:{value:"Share Transcript",original:"Share Transcript"},f1:!1,icon:Pe.link})}async run(e,t){const n=e.get(Hh);const p=hBy(e,typeof t=="string"?t:void 0);await n.shareConversation(1)}};ie([zs(H8t)],YBp.prototype,"run",null);qe(YBp);',
    '{command:{id:H8t,title:"Share Transcript",icon:Pe.link},group:"1_chatTools",order:2,when:he.and(Su.Scheme.isEqualTo(gt.composer),kKt)},{command:{id:a$s,title:"Copy Request ID"},group:"1_chatTools",order:3,when:Su.Scheme.isEqualTo(gt.composer)}',
  ].join("\n");
  const cache = applyShareCachePatch(desktop);
  assert.strictEqual(cache.status, "inserted", cache.detail);
  assert.ok(cache.source.includes('ie([zs("composer.cacheTranscript")]'));
  assert.ok(cache.source.includes('ie([zs("shareImageMirror.forkCache")]'));
  assert.ok(cache.source.includes("qe(__ShareTrimCacheCommand)"));
  assert.ok(cache.source.includes("qe(__ShareTrimForkCommand)"));
  assert.ok(cache.source.includes("Ee.joinPath"));
  assert.ok(cache.source.includes("wi.fromString"));
  assert.ok(cache.source.includes("bubbleId:zn()"));
  assert.ok(cache.source.includes("workspaceStorageHome"));
  assert.ok(cache.source.includes("share-trim-images"));
  assert.ok(!cache.source.includes("joinPath(imgDir"));
  assert.ok(!cache.source.includes("__decorate(["));
  const staleImages = cache.source.replace("workspaceStorageHome", "oldImageHome");
  const upgradedImages = applyShareCachePatch(staleImages);
  assert.strictEqual(upgradedImages.status, "inserted", upgradedImages.detail);
  assert.ok(upgradedImages.source.includes("workspaceStorageHome"));
  assert.ok(!upgradedImages.source.includes("oldImageHome"));
  const editor = applyEditorTitleCachePatch(desktop);
  assert.strictEqual(editor.status, "inserted", editor.detail);
  assert.ok(editor.source.includes('id:a$s,title:"Copy Request ID"'));
  assert.ok(editor.source.includes("order:2.5,when:Su.Scheme.isEqualTo(gt.composer)"));
  const menu = editor.source.slice(editor.source.indexOf("{command:{id:H8t"));
  new Function(`return [${menu}];`);

  const bracedWhen =
    '{command:{id:H8t,title:"Share Transcript",icon:Pe.link},group:"1_chatTools",order:2,when:Ctx.and(Ctx.equals("x","}"),Flag)},{command:{id:a$s,title:"Copy Request ID"},group:"1_chatTools",order:3,when:Su.Scheme.isEqualTo(gt.composer)}';
  const braced = applyEditorTitleCachePatch(bracedWhen);
  assert.strictEqual(braced.status, "inserted", braced.detail);
  assert.ok(braced.source.includes('Ctx.equals("x","}"),Flag'));

  const glass = [
    'Tg({id:DHt,label:"Share Transcript",enabled:!0,run:()=>l(DHt)})]:[],Tg({id:T0n,label:"Copy Request ID"',
    'async forkSharedConversation(t,e){if(!z6e()){return}n=xi();const o=this.modelConfigService.getModelConfig("composer"),a={...L4(o,n),name:`t`,workspaceIdentifier:T0(this.workspaceContextService.getWorkspace())},c=s.messages.map(u=>({...X_(),type:u.type}))',
    "folderUri:rt.file(h)",
    "bufferOrReadableOrStream:wr.fromString(A)",
    'var XG_=class extends sn{constructor(){super({id:DHt,title:{value:"Share Transcript",original:"Share Transcript"},f1:!1})}async run(t,e){const n=t.get(Zh);const h=FMw(t,typeof e=="string"?e:void 0);await n.shareConversation(1)}};Re([la(DHt)],XG_.prototype,"run",null);Ht(XG_);',
  ].join("\n");
  const glassCache = applyGlassShareCachePatch(glass);
  assert.strictEqual(glassCache.status, "inserted", glassCache.detail);
  assert.ok(glassCache.source.includes('Re([la("composer.cacheTranscript")]'));
  assert.ok(glassCache.source.includes("Ht(__ShareTrimForkCommand)"));
  assert.ok(glassCache.source.includes("rt.joinPath"));
  assert.ok(glassCache.source.includes("wr.wrap"));
  assert.ok(glassCache.source.includes("const base=X_()"));
  assert.ok(!glassCache.source.includes("Ze.joinPath"));
}

function testCursor33338Shape() {
  const desktop = [
    'var Z4t="Share Transcript",cSc=`${Z4t} (team)`',
    'hl({id:e5e,label:o?Z4t:cSc,enabled:o,run:()=>c(e5e)})' + "]:[]," + 'hl({id:UKe,label:"Copy Request ID"',
    'async forkSharedConversation(e,t){if(!$Ie()){return}i=si();const o=this.modelConfigService.getModelConfig("composer"),a={...QI(o,i),name:`t`,workspaceIdentifier:km(this.workspaceContextService.getWorkspace())},l=s.messages.map(d=>({...vh(),type:d.type}))',
    "te.joinPath(a,b);te.file(p);bufferOrReadableOrStream:yi.fromString(A)",
    'var Rjc=class extends Me{constructor(){super({id:e5e,title:{value:Z4t,original:Z4t},f1:!1})}async run(e,t){const i=e.get(pc);const h=e8m(e,typeof t=="string"?t:void 0);await i.shareConversation(1)}};F([cr(e5e)],Rjc.prototype,"run",null);Se(Rjc);',
  ].join("\n");
  const cache = applyShareCachePatch(desktop);
  assert.strictEqual(cache.status, "inserted", cache.detail);
  assert.ok(cache.source.includes("label:o?Z4t:cSc"));
  assert.ok(cache.source.includes('__n="Session transfer"'));
  assert.ok(cache.source.includes("te.joinPath"));
  assert.ok(cache.source.includes("yi."));
  assert.ok(cache.source.includes("si()"));
  assert.ok(cache.source.includes("Se(__ShareTrimForkCommand)"));
  assert.ok(cache.source.includes("e.get(pc).cacheTranscript"));
  assert.strictEqual(applyShareCachePatch(cache.source).status, "already");
  const editor = applyEditorTitleCachePatch(
    [
      'var Z4t="Share Transcript"',
      'var cBr=[{command:{id:BKe,title:"Export Transcript",icon:ue.saveAll},group:"1_chatTools",order:1,when:Za.Scheme.isEqualTo(Re.composer)},{command:{id:e5e,title:Z4t,icon:ue.link},group:"1_chatTools",order:2,when:z.and(Za.Scheme.isEqualTo(Re.composer),_ot)},{command:Djc,group:"1_chatTools",order:2,when:z.and(Za.Scheme.isEqualTo(Re.composer),Mjc)},{command:{id:Rbn,title:"Copy Request ID"},group:"1_chatTools",order:3,when:Za.Scheme.isEqualTo(Re.composer)}]',
    ].join("\n")
  );
  assert.strictEqual(editor.status, "inserted", editor.detail);
  assert.ok(editor.source.includes("title:Z4t,icon:ue.link"));
  assert.ok(editor.source.includes("order:2.5,when:z.and(Za.Scheme.isEqualTo(Re.composer),_ot)"));
  assert.ok(editor.source.includes("{command:Djc,group:"));
  assert.strictEqual(applyEditorTitleCachePatch(editor.source).status, "already");

  const glass = [
    'var bNt="Share Transcript",APr=`${bNt} (team)`',
    'Xd({id:KGe,label:o?bNt:APr,enabled:o,run:()=>c(KGe)})' + "]:[]," + 'Xd({id:BMt,label:"Copy Request ID"',
    'async forkSharedConversation(t,e){if(!nTe()){return}n=Hn();const o=this.modelConfigService.getModelConfig("composer"),a={...mP(o,n),name:`t`,workspaceIdentifier:v_(this.workspaceContextService.getWorkspace())},l=r.messages.map(d=>({...gm(),type:d.type}))',
    "Ne.joinPath(a,b);Ne.file(p);bufferOrReadableOrStream:Di.fromString(R)",
    'var pim=class extends Nt{constructor(){super({id:KGe,title:{value:bNt,original:bNt},f1:!1})}async run(t,e){const n=t.get(Ad);const h=xiS(t,typeof e=="string"?e:void 0);await n.shareConversation(1)}};ae([Hr(KGe)],pim.prototype,"run",null);kt(pim);',
  ].join("\n");
  const glassCache = applyGlassShareCachePatch(glass);
  assert.strictEqual(glassCache.status, "inserted", glassCache.detail);
  assert.ok(glassCache.source.includes("Ne.joinPath"));
  assert.ok(glassCache.source.includes("t.get(Ad).forkCachedTranscript"));
}

async function main() {
  await testKeepsLongestSuffix();
  await testKeepsImagesFromTrimmedMessages();
  await testMaxAttemptsStopsTheSearch();
  await testMinAttemptsKeepsSearching();
  await testMinStopsOnceASuccessExists();
  await testMaxStopsWithoutSuccess();
  await testPlanSwitchAppliesToEveryRound();
  await testUnchangedWhenItFits();
  await testTrimCanBeTurnedOff();
  await testOtherErrorsPropagate();
  await testTruncatesASingleOversizedMessage();
  testShrinkDropsImagesAndBytes();
  testTooBigDetector();
  testPatchRoundTrip();
  testCachePatch();
  testGlassCachePatch();
  testEditorTitleCachePatch();
  testRenamedBundle();
  testCursor32412Shape();
  testCursor33338Shape();
  console.log("share trim tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
