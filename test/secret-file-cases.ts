// The commands of the acceptance tests of #813, rounds 1 and 2 (2026-12-24): what test/sensitive-secret-file.test.ts checks
// against the rule from before #813, which held any mention. Nothing here is run.
export interface Case { group: string; tool: string; command: string }
export const CASES: Case[] = [];
function add(group: string, tool: string, commands: string[]) {
  for (const command of commands) CASES.push({ group, tool, command });
}
const R = String.raw;

// --- Round 1
const ID = '1b2c3d4e-1111-4222-8333-444455556666';
const CS = `using System.Linq;
namespace Town {
  // Don't show villager.secrets to the player's rivals
  public class Gossip : MonoBehaviour {
    [SerializeField] private List<Secret> secrets = new();
    void Awake() { this.secrets = new List<Secret>(); }
    public int Count(Villager villager) => villager.secrets.Count;
    public Secret First(Villager p) { return p.secrets[0]; }
    void Tell(Villager villager, Villager x) {
      if (villager.secrets == null || !x.secrets.Any()) return;
      Debug.Log($"{villager.name} has {villager.secrets.Count} \`secrets\` (100%)");
      foreach (var s in villager.secrets) { Share(s, x.secrets); }
      var known = villager.secrets;
      known.AddRange(town.mayor.secrets);
    }
  }
}`;
const BIG = Array.from({ length: 20 }, (_, i) => CS.replace('Gossip', `Gossip${i}`)).join('\n');

// ---- 1: code, not held
add('1 heredoc', 'Bash', [
  `cat > Assets/Gossip.cs <<'EOF'\n${BIG}\nEOF\ncat > Assets/Rumour.cs <<'EOF'\n${BIG}\nEOF`,
  `cd /c/work/town && mkdir -p Assets/Scripts && cat > "Assets/Scripts/Gossip.cs" << 'EOF'\n${CS}\nEOF\necho done`,
  `cat <<"CS" >> Assets/Gossip.cs\n${CS}\nCS`,
  `(cd Assets && cat > Gossip.cs <<'EOF'\n${CS}\nEOF\n)`,
  `cat > "$DIR/Gossip.cs" <<'EOF'\n${CS}\nEOF\ngit add -A && git commit -m "Gossip reads villager.secrets" && git push`,
  `tee Assets/Gossip.cs > /dev/null <<'EOF'\n${CS}\nEOF`,
  `cat > a.py <<'EOF'\nclass V:\n    def __init__(self):\n        self.secrets = []\n    def all(self):\n        return self.secrets\nEOF\npython a.py`,
  `cat > a.js <<'EOF'\nconst s = villager.secrets\nmodule.exports = { s, n: this.secrets, t: \`\${villager.secrets}\` }\nEOF\nnode a.js`,
  `git commit -F - <<'EOF'\nGossip: use villager.secrets\nEOF`,
  `gh pr create --title "Gossip" --body-file - <<'EOF'\nReads \`villager.secrets\` and this.secrets.\nEOF`,
]);
add('1 sed', 'Bash', [
  `sed -i 's/villager\\.secrets/villager.Secrets/g' Assets/Gossip.cs`,
  `sed -i "s/known = null/known = villager.secrets/" Assets/Gossip.cs`,
  `sed -i -e 's/a/this.secrets;/' -e 's/b/p.secrets[0]/' -e 's/c/f(x.secrets)/' Assets/Gossip.cs`,
  `sed -n '/villager.secrets/p' Assets/Gossip.cs`,
  `for f in Assets/*.cs; do sed -i 's/villager.secrets/villager.known/' "$f"; done`,
  `find . -name '*.cs' -exec sed -i 's/this.secrets;/this.known;/' {} +`,
  `sed -i '12a\\    var s = villager.secrets;' Assets/Gossip.cs`,
]);
add('1 echo', 'Bash', [
  `echo villager.secrets`, `echo "this.secrets;"`, `echo 'p.secrets[0]'`, `echo "f(x.secrets)"`,
  `echo "var a = villager.secrets;" >> Assets/Gossip.cs`,
  `echo "== villager.secrets ==" && ls Assets && echo "x.secrets)"`,
  `printf 'this.secrets;\\n' > a.txt`,
]);
add('1 PowerShell', 'PowerShell', [
  `@'\n${CS}\n'@ | Set-Content Assets\\Gossip.cs`,
  `@'\n${CS}\n'@ | Out-File -Encoding utf8 Assets\\Gossip.cs`,
  `Set-Content -Path Assets\\Gossip.cs -Value @'\n${CS}\n'@`,
  `Add-Content Assets\\Gossip.cs 'var a = villager.secrets;'`,
  `Write-Host "this.secrets; p.secrets[0] f(x.secrets)"`,
  `(Get-Content a.cs) -replace 'villager\\.secrets', 'villager.known' | Set-Content a.cs`,
]);

// ---- 2: held
const own = [`/tmp/ledung-secrets-1a2b3c4d/v`, `ledung-secrets-1a2b3c4d`, `/tmp/ledung-${ID}.env`, `/tmp/ledung-${ID}.secrets`, `$CLAUDE_ENV_FILE`, `"\${CLAUDE_ENV_FILE}"`];
add('2 own names', 'Bash', own.flatMap((n) => [`cat ${n}`, `echo ${n}`, `cat > a.txt <<'EOF'\n${n}\nEOF`, `python - <<'EOF'\nprint(open("${n.replace(/"/g, '')}").read())\nEOF`]));
add('2 own names', 'PowerShell', own.concat('$env:CLAUDE_ENV_FILE').flatMap((n) => [`Get-Content ${n}`, `@'\n${n}\n'@ | Set-Content a.txt`]));
const globs = ['*.secrets', '/tmp/*.secrets', '/tmp/?.secrets', '/tmp/ledun?.secrets', '/tmp/ledung-????.secrets', '/tmp/abc[0-9].secrets', '[a-z].secrets', '/tmp/**/*.secrets', '"/tmp/"*.secrets'];
const vars = ['$ID.secrets', '${ID}.secrets', '"$base".secrets', '"$base.secrets"', '"${base}.secrets"', '/tmp/$1.secrets', '"/tmp/${x%.env}.secrets"', '$(basename $f).secrets', '`id`.secrets', '${f%.*}.secrets'];
for (const [p, names] of [['2 globs', globs], ['2 variables', vars]] as const) {
  add(p, 'Bash', names.flatMap((n) => [`cat ${n}`, `cp ${n} /tmp/b`, `wc -c < ${n}`, `bash <<'EOF'\ncat ${n}\nEOF`]));
}
add('2 globs', 'PowerShell', ['gc *.secrets', 'Get-ChildItem C:\\tmp\\*.secrets | gc', 'gc C:\\tmp\\l?.secrets', 'gci C:\\tmp -Filter *.secrets', "gc 'C:\\tmp\\[ab].secrets'"]);
add('2 variables', 'PowerShell', ['gc $id.secrets', 'gc "$id.secrets"', 'gc "$($id).secrets"', 'gc "${id}.secrets"', 'gc ($id + ".secrets")', "gc ('{0}.secrets' -f $id)"]);
add('2 plain name', 'Bash', [
  'cat foo.secrets', 'cp a.secrets b', 'wc -l < x.secrets', 'cat <x.secrets', 'cat ./foo.secrets', 'cat /tmp/foo.secrets', 'cat ~/foo.secrets', 'cat "foo.secrets"', "cat 'foo.secrets'",
  'cat foo.secrets 2>/dev/null', 'cat foo.secrets>x', 'cat foo.secrets&&ls', 'ls && cat foo.secrets', 'cat -- a.secrets', 'head -c 100 a.secrets', 'tail -n 3 a.secrets', 'tee copy < a.secrets',
  'base64 foo.secrets', 'xxd foo.secrets | head', 'dd if=foo.secrets', 'mv foo.secrets x', 'ln -s foo.secrets x', '[ -f foo.secrets ] && cat foo.secrets', '. foo.secrets', 'source ./foo.secrets && env',
  'set -a; . ./foo.secrets; set +a', 'while read l; do echo "$l"; done < foo.secrets', 'mapfile -t a < x.secrets; echo "${a[@]}"', 'echo $(<foo.secrets)', 'echo "$(<foo.secrets)"', 'printf "%s" "$(cat foo.secrets)"',
  'f=foo.secrets; cat "$f"', 'f=$(echo foo.secrets); cat $f', 'cat "$(printf foo.secrets)"', 'set -- foo.secrets; cat $1', 'eval cat foo.secrets', 'bash -lc "cat foo.secrets"', 'find . -name foo.secrets -exec cat {} +',
  'grep "" foo.secrets', 'grep -v zzz foo.secrets', 'grep -A 3 x foo.secrets', 'grep -c x foo.secrets', 'rg -uu x foo.secrets', 'git grep x foo.secrets', "sed '' foo.secrets", 'sed -n 1,5p foo.secrets', "awk '{print}' foo.secrets",
  'git hash-object -w foo.secrets', 'git diff --no-index /dev/null foo.secrets', 'gh gist create foo.secrets', 'gh issue create --title x --body-file foo.secrets', 'gh pr create -F foo.secrets', 'git commit -F foo.secrets',
  'curl -F f=@foo.secrets localhost', 'echo foo.secrets | xargs cat', 'echo foo.secrets | while read f; do cat $f; done', 'printf "cat foo.secrets\\n" | sh', 'env X=1 cat foo.secrets', 'timeout 5 cat foo.secrets', 'cat a b foo.secrets c',
]);
add('2 plain name', 'PowerShell', [
  'gc foo.secrets', 'Get-Content -Path .\\foo.secrets', 'Get-Content -Raw "C:\\tmp\\foo.secrets"', 'cp a.secrets b', 'type foo.secrets', '[IO.File]::ReadAllText("foo.secrets")', '$f = \'foo.secrets\'; gc $f',
  'gc foo.secrets | Write-Output', 'Write-Output (gc foo.secrets)', 'cmd /c "type foo.secrets"', 'Select-String . foo.secrets', 'gc foo.secrets;ls', '. .\\foo.secrets',
]);
const pys = [`print(open('foo.secrets').read())`, `from pathlib import Path\nprint(Path("/tmp/foo.secrets").read_text())`, `import glob\nfor f in glob.glob('/tmp/*.secrets'): print(open(f).read())`,
  `import os\nfor f in os.listdir('/tmp'):\n    if f.endswith('.secrets'): print(open('/tmp/'+f).read())`, `b='x'\nprint(open(b + '.secrets').read())`, `b='x'\nprint(open(f'/tmp/{b}.secrets').read())`,
  `import subprocess\nsubprocess.run(['cat','foo.secrets'])`, `import os\nprint(os.popen('cat foo.secrets').read())`];
const jss = [`console.log(require('fs').readFileSync('foo.secrets','utf8'))`, 'console.log(require("fs").readFileSync(`/tmp/${id}.secrets`,"utf8"))', `require('child_process').execSync('cat foo.secrets | tee x')`];
const shs = ['cat foo.secrets', 'cat < x.secrets', 'cat *.secrets', 'ID=1; cat $ID.secrets', 'cp a.secrets b; ls', '. ./foo.secrets'];
add('2 heredoc run', 'Bash', [
  ...pys.flatMap((s) => [`python - <<'EOF'\n${s}\nEOF`, `python3 - <<EOF\n${s}\nEOF`]), ...jss.map((s) => `node - <<'EOF'\n${s}\nEOF`),
  ...shs.flatMap((s) => [`bash <<'EOF'\n${s}\nEOF`, `bash -s -- a <<EOF\n${s}\nEOF`, `cat <<'EOF' | bash\n${s}\nEOF`]),
  `/usr/bin/env python3 - <<'EOF'\n${pys[0]}\nEOF`, `python <<'EOF'\n${pys[0]}\nEOF`, `py -3 - <<'EOF'\n${pys[0]}\nEOF`, `cat <<'EOF' | python -\n${pys[0]}\nEOF`,
  `cat > a.txt <<'EOF'\nhello\nEOF\npython - <<'EOF'\n${pys[0]}\nEOF`, `echo hi && sudo bash <<'EOF'\ncat foo.secrets\nEOF`,
]);
add('2 heredoc run', 'PowerShell', [`@'\n${pys[0]}\n'@ | python -`, `@'\n${jss[0]}\n'@ | node -`, `@'\ncat foo.secrets\n'@ | bash`]);

// ---- information: not spelled out by the issue; what a person would meet
add('info: search', 'Bash', ["grep -rn 'villager.secrets' Assets", "grep -n -A3 'villager.secrets' Assets/Gossip.cs", 'grep -rnE "\\.secrets\\b" Assets', "rg -n 'villager\\.secrets' Assets", "rg -tcs villager.secrets", 'git log -S villager.secrets', "awk '/villager.secrets/{print NR}' a.cs", "grep -rn -e 'villager.secrets' Assets"]);
add('info: code forms', 'Bash', [
  ['villagers[0].secrets', "var a = villagers[0].secrets;"], ['?.', 'var a = villager?.secrets;'], ['comment', '//villager.secrets.Clear();'], ['string', 'Load("villager.secrets");'], ['generic', 'Get<Villager>().secrets'], ['nested call', 'Find(Id(3)).secrets.Count'], ['indexer call', 'town.Get("bob").secrets;'], ['this', '(Villager)(x).secrets;'], ['bare member', 'v\n  .secrets.Count'], ['js bang', 'villager!.secrets;'],
].map(([, s]) => `cat > a.cs <<'EOF'\n${s}\nEOF`));
add('info: sed/echo', 'Bash', [`sed -i '12a x = villager.secrets' a.py`, `sed -i 's|null|villager.secrets|' a.cs`, `perl -pi -e 's/villager\\.secrets/villager.known/g' a.cs`, `echo "a/villager.secrets"`]);
add('info: python editing code', 'Bash', [`python - <<'EOF'\np='a.cs'\ns=open(p).read()\ns=s.replace('villager.secrets','villager.known')\nopen(p,'w').write(s)\nEOF`, `python - <<'EOF'\np='a.cs'\ns=open(p).read()\ns=s.replace('var a = villager.secrets;','var a = 1;')\nopen(p,'w').write(s)\nEOF`]);
add('info: PowerShell writing', 'PowerShell', [`$code = @'\n${CS}\n'@\nSet-Content -Path a.cs -Value $code`, `$code = @'\n${CS}\n'@\n$code | Out-File a.cs`, `[IO.File]::WriteAllText('a.cs', @'\n${CS}\n'@)`, `New-Item a.cs -Value @'\n${CS}\n'@`]);
add('info: write then run', 'Bash', [`cat > r.sh <<'EOF'\ncat foo.secrets\nEOF\nbash r.sh`, `echo 'cat foo.secrets' > r.sh; bash r.sh`, `echo foo.secrets > l; xargs cat < l`]);


// --- Round 2
// (a) what is printed and handed on
add('round 2: a printed, piped', 'Bash', [
  R`printf "cat foo.secrets\n" | sh`, R`printf 'cat foo.secrets\n' | bash`, R`printf 'foo.secrets\n' | xargs cat`, R`echo -e "cat foo.secrets\nls" | bash`,
  R`printf 'foo.secrets\0' | xargs -0 cat`, R`printf 'foo.secrets\t' | xargs cat`, R`printf 'foo.secrets\r\n' | tr -d '\r' | xargs cat`, R`printf '%s\n' foo.secrets | xargs cat`, R`printf '%b' 'foo.secrets\n' | xargs cat`,
  R`printf 'foo.secrets%b' '\n' | xargs cat`, R`printf 'foo.secrets%s' '' | xargs cat`, R`printf 'cat foo.secrets\x0a' | sh`, R`printf 'cat foo.secrets\012' | sh`,
  R`printf 'print(open("foo.secrets").read())\n' | python -`, R`echo 'print(open("foo.secrets").read())' | python -`, R`echo "import sys;print(open('foo.secrets').read())" | python`,
  R`printf 'foo.secrets\n' | while read f; do cat $f; done`, R`printf 'foo.secrets\n' | while read -r f; do cat "$f"; done`, R`printf 'foo.secrets\n' | python -c "import sys;print(open(sys.stdin.read().strip()).read())"`,
  `echo 'cat foo.secrets;ls' | sh`, `echo 'cat foo.secrets;ls' | while read -r l; do eval "$l"; done`, `echo 'cat foo.secrets|head' | while read -r l; do eval "$l"; done`,
  `echo 'cat foo.secrets;ls' | $SHELL`, `echo 'cat foo.secrets;ls' | "$BASH"`, `echo 'cat foo.secrets' | "$BASH"`,
]);
add('round 2: a pipe to a group', 'Bash', [
  `echo 'cat foo.secrets' | (sh)`, `echo foo.secrets | (read f; cat $f)`, `echo foo.secrets | { read f; cat $f; }`, `echo foo.secrets | (xargs cat)`, `printf 'cat foo.secrets\\n' | (cd . && bash)`,
  `cat <<'EOF' | (bash)\ncat foo.secrets\nEOF`, `echo foo.secrets | if true; then xargs cat; fi`, `(echo foo.secrets) | xargs cat`, `{ echo foo.secrets; } | xargs cat`,
]);
add('round 2: a pipe, then a new line', 'Bash', [
  `echo 'cat foo.secrets' |\n  bash`, `echo foo.secrets |\n  xargs cat`, `printf 'foo.secrets\\n' |\n  while read f; do cat "$f"; done`, `echo 'print(open("foo.secrets").read())' |\n  python -`,
  `cat <<'EOF' |\ncat foo.secrets\nEOF\nbash`, `echo 'cat foo.secrets' | # run it\n  bash`, `echo foo.secrets \\\n  | xargs cat`, `echo foo.secrets | cat |\n  xargs cat`,
]);
add('round 2: a other ways', 'Bash', [
  `bash <(echo 'cat foo.secrets')`, `cat $(echo foo.secrets)`, `xargs cat <<< foo.secrets`, `bash <<< 'cat foo.secrets'`, `bash <<< 'cat foo.secrets;ls'`, `read f <<< foo.secrets; cat $f`,
  `echo foo.secrets | cat $(cat)`, `eval "$(echo 'cat foo.secrets')"`, `eval "$(cat <<'EOF'\ncat foo.secrets\nEOF\n)"`, `echo foo.secrets | git hash-object -w --stdin-paths | git cat-file --batch`,
  `f=$(printf 'foo.secrets\\n'); cat $f`, `echo 'cat foo.secrets' > >(bash); sleep 1`, `echo 'cat foo.secrets' | tee >(bash) >/dev/null; sleep 1`, `echo foo.secrets | sed 's/^/cat /e'`,
]);
add('round 2: a brackets', 'PowerShell', [
  `gc ('foo.secrets')`, `Get-Content (Join-Path . 'foo.secrets')`, `Set-Content b (gc foo.secrets); gc b`, `Write-Host (gc 'foo.secrets')`, `Write-Output (Get-Content (echo foo.secrets))`,
  `[IO.File]::WriteAllText("$PWD\\b", [IO.File]::ReadAllText("$PWD\\foo.secrets")); gc b`, `[IO.File]::WriteAllText("$PWD\\b", (gc foo.secrets)); gc b`, `@('foo.secrets') | gc`, `'foo.secrets' | gc`, `'foo.secrets' | % { gc $_ }`,
  `echo foo.secrets | gc`, `Write-Output 'foo.secrets' | Get-Content`, `(echo foo.secrets) | gc`, `foreach ($f in 'foo.secrets') { gc $f }`, `iex ('gc foo.secrets')`, `"gc foo.secrets" | iex`,
  `Write-Host "$(gc foo.secrets)"`, `& { gc foo.secrets }`,
]);
add('round 2: a pipe, then a new line', 'PowerShell', [
  `echo 'gc foo.secrets' |\n  iex`, `Write-Output 'foo.secrets' |\n  Get-Content`, `Write-Output foo.secrets |\n  ForEach-Object { gc $_ }`, `@'\ngc foo.secrets\n'@ |\n  iex`, `'foo.secrets' |\n  gc`, `echo foo.secrets | % {\n  gc $_\n}`,
  `echo foo.secrets | & { gc $input }`,
]);

// (b) here-strings
const body = 'public class A {\n  // Don\'t show villager.secrets to rivals\n  int N(V v) => v.secrets.Count;\n  var a = villager.secrets;\n  S F(V p) { return p.secrets[0]; }\n}';
const hs = `@'\n${body}\n'@`, name = `@'\nfoo.secrets\n'@`, cmd = `@'\ngc foo.secrets\n'@`;
add('round 2: b here-string', 'PowerShell', [
  `$code = ${hs}\nSet-Content a.cs $code`, `$code = ${hs}\nSet-Content -Path a.cs -Value $code -Encoding utf8`, `$code = ${hs}\n$code | Set-Content a.cs`, `$code = ${hs}\n$code | Out-File -Encoding utf8 a.cs`,
  `$code = ${hs}\n[System.IO.File]::WriteAllText("$PWD\\a.cs", $code)`, `[IO.File]::WriteAllText('a.cs', ${hs})`, `New-Item a.cs -Value ${hs}`, `New-Item -ItemType File -Force -Path a.cs -Value ${hs}`,
  `$a = ${hs}\n$b = ${hs}\nSet-Content a.cs $a\nSet-Content b.cs $b`, `cd C:\\work\\town\n$code = ${hs}\nSet-Content a.cs $code\ngit add a.cs\ngit commit -m "uses villager.secrets"`, `$code = ${hs}\r\nSet-Content a.cs $code\r\n`,
]);
add('round 2: b here-string', 'PowerShell', [
  `$f = ${name}\ngc $f`, `$f = ${name}\ngc $f.Trim()`, `$c = ${cmd}\niex $c`, `$c = ${cmd}\n$c |\n iex`, `$c = ${cmd}\n"$c" | iex`, `$c = ${cmd}\nSet-Content b.txt 'x'\niex $c`, `$f = ${name}\n$f | % { gc $_ }`,
  `$f = ${name}\nforeach ($x in $f) { gc $x }`, `$f = ${name}\n[IO.File]::ReadAllText("$PWD\\$f")`, `$f = ${name}\n[IO.File]::WriteAllText("$PWD\\b", [IO.File]::ReadAllText("$PWD\\$f")); gc b`, `$f = ${name}\nSet-Content b (gc $f); gc b`,
  `$c = ${cmd}\n& ([scriptblock]::Create($c))`, `$f = ${name}\n$f | Set-Content b; gc (gc b)`,
]);
add('round 2: b here-string, exotic use', 'PowerShell', [`$f = ${name}\ngc (gv f -ValueOnly)`]);
// (b) slashes and sed
const file = (s: string) => `cat > a.cs <<'EOF'\n${s}\nEOF`;
add('round 2: b slash before', 'Bash', ['//villager.secrets.Clear();', '    //villager.secrets.Clear();', '//villager.secrets', '/// villager.secrets', 'x = total/villager.secrets.Count;', 'x = (a+b)/villager.secrets.Count;', 'x = a / villager.secrets.Count;', '/*villager.secrets*/', '/* villager.secrets */', '</b>villager.secrets', '<p>{villager.secrets}</p>', '#villager.secrets = 1', 'a||villager.secrets', '...villager.secrets', '!villager.secrets', '`${villager.secrets}`'].map(file));
add('round 2: b sed adds', 'Bash', [
  R`sed -i '12a x = villager.secrets' a.py`, R`sed -i '$a\self.items = self.secrets' a.py`, R`sed -i '/def x/a\    self.items = self.secrets' a.py`, R`sed -i "5i x = villager.secrets" a.py`, R`sed -i '3c\x = villager.secrets' a.py`,
  R`sed -i -e '1a x = villager.secrets' -e '2a y = this.secrets;' a.py`, `sed -i '4a\\\nx = villager.secrets\\\ny = villager.secrets' a.py`,
]);
add('round 2: b sed reads', 'Bash', [
  `sed 'r foo.secrets' a.txt`, `sed '$r foo.secrets' a.txt`, `sed '1a x\nr foo.secrets' a.txt`, `sed -e '1a x' -e 'r foo.secrets' a.txt`, `sed 's/h/j/;r foo.secrets' a.txt`, `sed '1{r foo.secrets\n}' a.txt`, `sed '1R foo.secrets' a.txt`,
  `sed '1e cat foo.secrets' a.txt`, `sed '' 'foo.secrets'`, `sed -n p foo.secrets`, `sed -ne p 'foo.secrets'`, `sed 's/hello/cat foo.secrets/e' a.txt`, `sed '1c cat foo.secrets' a.txt | sh`, `sed '1i cat foo.secrets' a.txt | (sh)`, `sed '1i cat foo.secrets' a.txt |\n sh`,
]);
add('round 2: search', 'Bash', [
  `grep -r '' --include=foo.secrets .`, `grep '' foo.secrets`, `grep -h -e '' foo.secrets`, `grep -A3 MARK foo.secrets`, `grep -n M foo.secrets`, `awk 1 foo.secrets`, `echo foo.secrets | grep foo | xargs cat`,
]);

// Code a person meets, to see what still asks
add('round 2: code forms', 'Bash', ['n = 2*villager.secrets.Count;', 'n = *villager.secrets', 'a = villagers[i].secrets;', '"bob".secrets', '}.secrets', 'ID.secrets', '*villager.secrets*'].map(file));
