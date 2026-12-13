#!/usr/bin/env node
// A stand-in for `shoutrrr send` in tests: logs every call and answers as told.
//
// State in $FAKE_SHOUTRRR_DIR:
//   sent.jsonl      one line per call: { url, title, message, args }
//   answers.json    { <url>: [{ code, stderr, hang }] }: each call to the URL takes the first answer;
//                   none left = success ("Notification sent", exit 0)
import fs from "node:fs";
import path from "node:path";

const dir = process.env.FAKE_SHOUTRRR_DIR;
if (!dir) {
  process.stderr.write("fake-shoutrrr: FAKE_SHOUTRRR_DIR is not set\n");
  process.exit(2);
}
const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const url = process.env.SHOUTRRR_URL;
if (args[0] !== "send" || !url || flag("message") === undefined) {
  process.stderr.write('Error: required flag(s) "message", "url" not set\n');
  process.exit(64);
}
fs.appendFileSync(path.join(dir, "sent.jsonl"), JSON.stringify({ url, title: flag("title"), message: flag("message"), args }) + "\n");

const answersFile = path.join(dir, "answers.json");
let answer;
if (fs.existsSync(answersFile)) {
  const answers = JSON.parse(fs.readFileSync(answersFile, "utf8"));
  answer = answers[url]?.shift();
  fs.writeFileSync(answersFile, JSON.stringify(answers));
}
if (answer?.hang) setInterval(() => {}, 1000);
else {
  process.stderr.write(answer?.stderr ?? "Notification sent\n");
  process.exit(answer?.code ?? 0);
}
