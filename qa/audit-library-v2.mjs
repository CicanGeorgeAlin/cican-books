import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import crypto from "node:crypto";

const root = process.cwd();
const read = p => fs.readFileSync(path.join(root,p),"utf8");
const fail = [];
const pass = [];
const warn = [];
const records = read("catalog/index.js").split("\n").filter(x => /^\\s*\\{ id:/.test(x)).map(line => ({
  id: line.match(/id:"([^"]+)"/)?.[1],
  title: line.match(/title:"([^"]+)"/)?.[1],
  author: line.match(/author:"([^"]+)"/)?.[1],
  status: line.match(/status:"([^"]+)"/)?.[1],
  visibility: line.match(/visibility:"([^"]+)"/)?.[1],
  fullBookReady: /fullBookReady:true/.test(line),
  rightsStatus: line.match(/rightsStatus:"([^"]+)"/)?.[1],
  source: line.match(/bookSource:"([^"]+)"/)?.[1]
}));
const ids = records.map(x=>x.id);
const duplicates = ids.filter((id,i)=>ids.indexOf(id)!==i);
if (!duplicates.length) pass.push("Unique catalogue IDs"); else fail.push("Duplicate IDs: "+duplicates.join(", "));
const publicBooks = records.filter(x=>x.visibility==="PUBLIC");
const unpublishedVisible = publicBooks.filter(x=>x.status!=="PUBLISHED");
if (!unpublishedVisible.length) pass.push("All PUBLIC books have PUBLISHED status");
else fail.push(unpublishedVisible.length+" PUBLIC books are not PUBLISHED: "+unpublishedVisible.map(x=>x.id+":"+x.status).join(", "));
const invalidStatuses = records.filter(x=>!["PUBLISHED","CONTENT_REVIEW","RIGHTS_REVIEW","READY_TO_PUBLISH","DRAFT"].includes(x.status));
if (!invalidStatuses.length) pass.push("Allowed catalogue statuses"); else fail.push("Invalid statuses: "+invalidStatuses.map(x=>x.id).join(", "));
const textHashes = new Map();
const bookResults = [];
for (const r of records) {
  const item = {id:r.id,title:r.title,visibility:r.visibility,status:r.status,checks:{}};
  const sourcePath = path.join(root,r.source||"");
  if (!r.id || !r.title || !r.author || !r.source || !fs.existsSync(sourcePath)) {
    item.error="Missing catalogue metadata or book source";
    fail.push(r.id+": "+item.error); bookResults.push(item); continue;
  }
  item.checks.sourceFile=true;
  const sandbox={window:{}};
  try {
    vm.runInNewContext(read(r.source),sandbox,{timeout:1000,filename:r.source});
    const book=sandbox.window.BOOK_READ;
    if (!book || book.title.toUpperCase()!==r.title || book.author!==r.author) throw new Error("Book metadata differs from catalogue");
    item.checks.metadata=true;
    if (!book.fullBookReady && r.fullBookReady) throw new Error("Catalogue claims complete book but reader source does not");
    const textPath=book.fullTextUrl ? path.resolve(root,book.fullTextUrl.replace(/^\\.\\//,"")) : null;
    let fullText=book.fullText;
    if (textPath) {
      if (!fs.existsSync(textPath)) throw new Error("Missing full-text asset: "+book.fullTextUrl);
      fullText=read(path.relative(root,textPath));
      item.checks.textAsset=true;
    } else item.checks.textAsset=!!fullText;
    if (typeof fullText!=="string" || fullText.trim().length<1000) throw new Error("No usable full text or text shorter than 1,000 characters");
    item.characters=fullText.length;
    item.words=fullText.trim().split(/\\s+/).length;
    item.sha256=crypto.createHash("sha256").update(fullText,"utf8").digest("hex");
    item.checks.textLength=true;
    if (textHashes.has(item.sha256)) warn.push("Identical text hash: "+r.id+" and "+textHashes.get(item.sha256));
    else textHashes.set(item.sha256,r.id);
    if (r.visibility==="PUBLIC" && r.status==="PUBLISHED" && r.rightsStatus!=="PUBLIC_DOMAIN_US_IRELAND") warn.push("Published book has non-standard rights label: "+r.id+" ("+r.rightsStatus+")");
    item.checks.readerSource=true;
  } catch(e) { item.error=e.message; fail.push(r.id+": "+e.message); }
  bookResults.push(item);
}
const sitemap=read("sitemap.xml");
const urls=[...sitemap.matchAll(/<loc>([^<]+)<\\/loc>/g)].map(m=>m[1]);
const expected=["https://cicangeorgealin.github.io/cican-books/"];
for (const r of publicBooks) expected.push("https://cicangeorgealin.github.io/cican-books/reader.html?book="+r.id);
const missing=expected.filter(x=>!urls.includes(x));
if (!missing.length) pass.push("Sitemap includes homepage and all PUBLIC books"); else fail.push("Sitemap missing "+missing.length+" expected URLs");
const report={
  generatedAt:new Date().toISOString(),
  summary:{catalogueBooks:records.length,publicBooks:publicBooks.length,publishedBooks:records.filter(x=>x.status==="PUBLISHED").length,visibleUnpublished:unpublishedVisible.length,bookSourcesPassed:bookResults.filter(x=>x.checks.readerSource).length,bookSourcesFailed:bookResults.filter(x=>x.error).length,passChecks:pass.length,failChecks:fail.length,warnings:warn.length,scorePercent:Math.round(bookResults.filter(x=>x.checks.readerSource).length/Math.max(1,records.length)*100)},
  pass,fail,warnings:warn,books:bookResults
};
fs.mkdirSync("artifacts",{recursive:true});
fs.writeFileSync("artifacts/cican-books-audit-v2.json",JSON.stringify(report,null,2)+"\n");
console.log(JSON.stringify(report.summary,null,2));
for(const x of pass) console.log("PASS:",x);
for(const x of warn) console.log("WARN:",x);
for(const x of fail) console.error("FAIL:",x);
if(fail.length) process.exitCode=1;
