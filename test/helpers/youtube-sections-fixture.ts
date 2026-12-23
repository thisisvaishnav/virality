import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthenticatedYouTubeSections } from "../../src/server/adapters/node-youtube-sections.js";
export async function createYouTubeSectionsFixture(privateOnMetadataCall = 0) {
  const root = await mkdtemp(join(tmpdir(), "youtube-sections-test-"));
  const cookieFile = join(root, "cookies.txt");
  await writeFile(cookieFile, "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tPRIVATE_TEST_SESSION\n", { mode: 0o600 });
  const binary = join(root, "provider"); const calls = join(root, "calls.jsonl");
  await writeFile(binary, `#!${process.execPath}
const fs=require('node:fs'),cp=require('node:child_process'),a=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(a)+'\\n');
const countFile=${JSON.stringify(join(root, 'metadata-count'))};let count=fs.existsSync(countFile)?Number(fs.readFileSync(countFile,'utf8')):0;if(a.includes('--print'))fs.writeFileSync(countFile,String(++count));
if(a.includes('--print')) console.log(JSON.stringify({id:'BaW_jenozKc',title:'Public fixture',duration:30,availability:count>=${privateOnMetadataCall || 9999}?'private':'public',is_live:false,formats:[{width:320,height:180,vcodec:'avc1',acodec:'none'}]}));
else { const audioOnly=a[a.indexOf('--format')+1].startsWith('ba'); const range=a[a.indexOf('--download-sections')+1].slice(1).split('-').map(Number);const args=a[a.indexOf('--downloader-args')+1];const filter=args?.match(/-vf "([^"]+)"/);cp.execFileSync('ffmpeg',['-v','error',...(audioOnly?[]:['-f','lavfi','-i','testsrc2=size=320x180:rate=15']),'-f','lavfi','-i','sine=frequency=440','-t',String(range[1]-range[0]),...(filter?['-vf',filter[1]]:[]),'-c:v','libx264','-preset','ultrafast','-threads','1','-c:a','aac','-f',audioOnly?'mp4':'matroska',a[a.indexOf('-o')+1]]); }
`, { mode: 0o700 });
  return { root, cookieFile, binary, calls, provider: new AuthenticatedYouTubeSections({ binary, cookieFile, tempRoot: root }) };
}
