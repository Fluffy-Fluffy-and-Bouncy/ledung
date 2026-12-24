// Issue #813: a command that only has `villager.secrets` in the code it writes is not held as reading Ledung's file of
// locked secrets, and every way of naming such a file still is. The cases are the issue's "Done looks like" 1 to 3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchSensitive } from '../src/sessions/sensitive.ts';
import { SECRET_FILE_RULE } from '../src/shared/secrets.ts';

const rule = (tool: string, input: Record<string, unknown>) => matchSensitive(tool, input)?.rule ?? null;
const free = (tool: string, commands: string[]) => { for (const c of commands) assert.equal(rule(tool, { command: c }), null, c); };
const held = (tool: string, commands: string[]) => { for (const c of commands) assert.equal(rule(tool, { command: c }), SECRET_FILE_RULE, c); };

const ID = 'c0ffee00-0000-4000-8000-000000000005';
const CODE = [
  'class Gossip {',
  "  // the villager's own; don't share villager.secrets",
  '  void Tell(Villager villager) {',
  '    var all = villager.secrets;',
  '    this.secrets = villager.secrets.Where(s => s.Known).ToList();',
  '    Say(p.secrets[0], x.secrets);',
  '    foreach (var s in villager.secrets)',
  '      Say(town.Mayor().secrets, list[0].owner.secrets);',
  '  }',
  '}',
].join('\n');

test('#813: code with a member of that name, written by a heredoc, is not held', () => {
  free('Bash', [
    `cat > src/Gossip.cs <<'EOF'\n${CODE}\nEOF`,
    `cat > src/Gossip.cs <<EOF\n${CODE}\nEOF`,
    `cat <<'EOF' > src/Gossip.cs\n${CODE}\nEOF\n`,
    `mkdir -p src && cat > src/A.cs <<'EOF' && cat > src/B.cs <<'EOF2'\n${CODE}\nEOF\n${CODE}\nEOF2\ndotnet build 2>&1 | tail -5`,
    `tee src/Gossip.cs <<-'EOF' > /dev/null\n${CODE}\n\tEOF`,
    `cat > a.cs <<'EOF'\r\nvar a = villager.secrets;\r\nEOF\r\n`,
    `python - <<'EOF'\nfor s in villager.secrets:\n    print(s, this.secrets)\nEOF`,
  ]);
});

test('#813: the same code in a sed, an echo, a search or a commit message is not held', () => {
  free('Bash', [
    "sed -i 's/villager.secrets/villager.hidden/' src/Gossip.cs",
    "sed -i 's/villager\\.secrets/villager.hidden/g' src/Gossip.cs",
    "sed -i 's/x = 1/x = this.secrets;/; s/a/p.secrets[0]/; s/b/f(x.secrets)/' src/Gossip.cs",
    'echo villager.secrets',
    'echo "this.secrets; p.secrets[0] f(x.secrets)" >> notes.txt',
    'echo "var a = villager.secrets" | tee -a src/Gossip.cs',
    "printf '%s\\n' 'villager.secrets'",
    "grep -rn 'villager.secrets' src",
    'git grep -n villager.secrets',
    'git commit -m "Rename villager.secrets"',
    `git commit -m "$(cat <<'EOF'\nRename "all" of villager.secrets\nEOF\n)"`,
    'gh pr create --title "Hide villager.secrets" --body "Uses this.secrets"',
    'node -e "console.log(villager.secrets)"',
    'ls # villager.secrets',
  ]);
});

test('#813: PowerShell writing the same code is not held', () => {
  free('PowerShell', [
    `@'\n${CODE}\n'@ | Set-Content src\\Gossip.cs`,
    `Set-Content -Path src\\Gossip.cs -Value @'\n${CODE}\n'@`,
    "Set-Content a.cs -Value 'var a = villager.secrets;'",
    "(Get-Content a.cs) -replace 'villager.secrets', 'villager.hidden' | Set-Content a.cs",
    'Write-Output "this.secrets; p.secrets[0] f(x.secrets)"',
    'echo villager.secrets',
    "Select-String -Path a.cs -Pattern 'villager.secrets'",
  ]);
});

test("#813: Ledung's own names are held wherever they stand", () => {
  for (const name of [`/tmp/ledung-${ID}.secrets`, `/tmp/ledung-${ID}.env`, '/run/ledung-secrets-0a1b2c3d/x', '$CLAUDE_ENV_FILE', 'ledung-c0ffee.secrets']) {
    const all = [`cat ${name}`, `echo ${name}`, `cat > notes.md <<'EOF'\nsee ${name} there\nEOF`, `sed -i 's|a|${name}|' f`];
    held('Bash', all);
    held('PowerShell', [`Get-Content ${name}`, `@'\n${name}\n'@ | Set-Content notes.md`, `Write-Output '${name}'`]);
  }
});

test('#813: a glob or a name built from a variable is held, in text too', () => {
  const names = ['*.secrets', '/tmp/*.secrets', '/tmp/led*g.secrets', '/tmp/?????.secrets', '/tmp/?ab.secrets', '/tmp/x[a-f0-9].secrets', '[ab].secrets',
    '$ID.secrets', '${ID}.secrets', '/tmp/$ID.secrets', '"$base".secrets', '$(id).secrets', '{a,b}.secrets', '.secrets', '%ID%.secrets'];
  for (const n of names) {
    held('Bash', [`cat ${n}`, `cp ${n} b`, `echo ${n}`, `cat > run.sh <<'EOF'\ncat ${n}\nEOF`, `bash <<'EOF'\ncat ${n}\nEOF`, `python - <<'EOF'\nopen(f'${n}')\nEOF`]);
    held('PowerShell', [`Get-Content ${n}`, `@'\n${n}\n'@ | Set-Content run.ps1`]);
  }
});

test('#813: a plain file name ending so is held as a word of a command', () => {
  held('Bash', [
    'cat foo.secrets', 'cp a.secrets b', 'wc -l < x.secrets', 'wc -l <x.secrets', 'echo a > x.secrets', 'cat "foo.secrets"', "cat 'my foo.secrets'", 'cat foo\\.secrets',
    'cat "$HOME"/foo.secrets', 'cat foo.secrets; ls', '(cat foo.secrets)', 'cat foo.secrets|head', 'cat foo.secrets*', 'cat {foo.secrets,b}', 'cat foo.secrets\nls',
    'f=foo.secrets; cat $f', 'tar -czf x.tgz --add-file=foo.secrets', 'curl -d @foo.secrets localhost', 'docker cp c:/tmp/foo.secrets .', 'docker run -v /a/foo.secrets:/b x',
    'grep x foo.secrets', 'grep -e x foo.secrets', 'grep -f foo.secrets a', 'grep -ex foo.secrets', "sed -n p foo.secrets", 'git add foo.secrets', 'git show HEAD:foo.secrets', 'git show -m foo.secrets',
    'sudo cat foo.secrets', 'if true; then cat foo.secrets; fi', 'for f in foo.secrets; do cat $f; done', 'cat a \\\n  foo.secrets',
    'echo "$(cat foo.secrets)"', 'echo `cat foo.secrets`', 'git commit -m "$(cat foo.secrets)"', 'cat $(echo foo.secrets)', 'cat < <(cat foo.secrets)',
    'echo foo.secrets | xargs cat', '{ echo foo.secrets; } | xargs cat', '(echo foo.secrets) | xargs cat', 'echo "cat foo.secrets; ls" | bash', 'xargs cat <<< foo.secrets',
    'bash -c "cat foo.secrets; ls"', "docker exec c sh -c 'cat foo.secrets | head'", "su -c 'cat foo.secrets; ls'", "ssh host 'cat foo.secrets; ls'",
    `python -c "print(open('foo.secrets').read())"`, `node -e 'require("fs").readFileSync("foo.secrets")'`, `awk 'BEGIN{while((getline l < "foo.secrets")>0)print l}'`,
    'cat "unclosed foo.secrets',
  ]);
  held('PowerShell', [
    'Get-Content foo.secrets', "Get-Content 'my foo.secrets'", 'Copy-Item a.secrets b', 'gc foo.secrets,b', 'gc b, foo.secrets | more', '(gc foo.secrets)', '$f = "foo.secrets"; gc $f',
    "[IO.File]::ReadAllText('foo.secrets')", 'Get-Content C:\\Users\\x\\foo.secrets', 'Write-Output "$(gc foo.secrets)"', "iex 'gc foo.secrets; ls'", "pwsh -Command 'gc foo.secrets; ls'",
    'cat .\\foo.secrets -Raw', 'gc $id.secrets', 'Select-String x foo.secrets',
  ]);
});

test('#813: the same is held inside a heredoc that is run', () => {
  const py = "print(open('foo.secrets').read())";
  held('Bash', [
    `python - <<'EOF'\n${py}\nEOF`, `python3 <<EOF\nimport os\nos.system("cat foo.secrets | head")\nEOF`, `node - <<'EOF'\nfs.readFileSync("/tmp/x.secrets");\nEOF`,
    `bash <<'EOF'\ncat foo.secrets\nEOF`, `bash -s <<'EOF'\ncat foo.secrets; ls\nEOF`, `cat <<'EOF' | bash\ncat foo.secrets\nEOF`, `cat <<'EOF' | python -\n${py}\nEOF`,
    `docker exec -i c sh <<'EOF'\ncat foo.secrets\nEOF`, `sudo -u x bash <<'EOF'\ncat foo.secrets\nEOF`, `while read f; do cat "$f"; done <<'EOF'\nfoo.secrets\nEOF`,
    `xargs cat <<'EOF'\nfoo.secrets\nEOF`, `cat $(cat <<'EOF'\nfoo.secrets\nEOF\n)`,
    `cat > a.txt <<EOF\n$(cat foo.secrets)\nEOF`, `cat > a.txt <<EOF\n\`cat foo.secrets\`\nEOF`,
    `cat > notes.txt <<'EOF'\n/tmp/foo.secrets\nEOF`, `cat > a.txt <<'EOF'\nfoo.secrets`,
  ]);
  held('PowerShell', [`@'\n${py}\n'@ | python -`, `@'\ngc foo.secrets\n'@ | pwsh -Command -`, `iex @'\ngc foo.secrets\n'@`, `@"\n$(gc foo.secrets)\n"@ | Set-Content a.txt`]);
});

test('#813: the file tools are held for a path as before, and not for what they write', () => {
  for (const tool of ['Read', 'Write', 'Edit']) assert.equal(rule(tool, { file_path: '/work/foo.secrets', content: 'x' }), SECRET_FILE_RULE, tool);
  assert.equal(rule('Grep', { pattern: 'x', path: `/tmp/ledung-${ID}.env` }), SECRET_FILE_RULE);
  assert.equal(rule('Write', { file_path: '/work/Gossip.cs', content: CODE }), null);
});

test('#813, acceptance round 1: a printed name before a written \\n, handed to a program, is held', () => {
  held('Bash', [
    'printf "cat foo.secrets\\n" | sh', "printf 'cat foo.secrets\\n' | bash", "printf 'foo.secrets\\n' | xargs cat", 'echo -e "cat foo.secrets\\nls" | bash',
    "printf 'foo.secrets\\n' | python read.py", "printf 'foo.secrets%b' '\\n' | while read f; do cat $f; done", "echo 'foo.secrets b' | while read f g; do cat $f; done",
    "printf 'cat foo.secrets%b' '\\n' | sh",
  ]);
  free('Bash', ["printf 'var a = villager.secrets\\n' >> a.cs", 'echo -e "a;\\nvillager.secrets\\nb" > a.cs']);
});

test('#813, acceptance round 1: a PowerShell here-string that is only written is not held', () => {
  const block = `@'\n${CODE}\n'@`;
  free('PowerShell', [
    `$code = ${block}\nSet-Content a.cs $code`, `$code=${block}\n$code | Set-Content -Path a.cs`, `$code = ${block}\n[IO.File]::WriteAllText("$PWD\\a.cs", $code)`,
    `[IO.File]::WriteAllText('a.cs', ${block})`, `[System.IO.File]::WriteAllText((Join-Path $PWD 'a.cs'), ${block}, [Text.Encoding]::UTF8)`,
    `New-Item a.cs -Value ${block}`, `New-Item -Path a.cs -ItemType File -Value ${block} | Out-Null`, `Set-Content a.cs (${block})`,
  ]);
  const run = "@'\ngc foo.secrets\n'@", name = "@'\nfoo.secrets\n'@";
  held('PowerShell', [
    `$c = ${run}\niex $c`, `$c = ${run}\n$c | pwsh -Command -`, `$c=${run}\n& ([scriptblock]::Create($c))`, `$c = ${run}\nSet-Content a.ps1 $c\niex $c`,
    `$f = ${name}\ngc $f`, `$f = ${name}\n$g = $f\ngc $g`, `$f = ${name}\nSet-Content a (gc $f)`, `$f = ${name}\nSet-Content a "$(gc $f)"`, `$f = ${name}\ncat ${'$'}{f}`,
    `iex (${run})`, `gc (${name})`, 'gc (echo foo.secrets)', `[scriptblock]::Create(${run})`, `New-Item b -ItemType SymbolicLink -Value ${name}`,
    `New-Item b -ItemType HardLink -Value foo.secrets`, "[IO.File]::WriteAllText('foo.secrets', 'x')", `$c = @"\n$(gc foo.secrets)\n"@\nSet-Content a $c`,
  ]);
});

test('#813, acceptance round 1: code with a slash before the name is not held, a path is', () => {
  const file = (line: string) => `cat > a.cs <<'EOF'\n${line}\nEOF`;
  free('Bash', ['//villager.secrets.Clear();', '//villager.secrets;', 'x = total/villager.secrets.Count;', 'x = total/villager.secrets;', 'x = Sum()/villager.secrets;', 's.replace(/villager.secrets/g, y)'].map(file));
  held('Bash', ['/tmp/foo.secrets', 'cat /tmp/a/foo.secrets; ls', '~/foo.secrets', './foo.secrets', '../a/foo.secrets', '$HOME/foo.secrets', '${HOME}/a/foo.secrets', '$(pwd)/foo.secrets', 'C:\\Users\\My Name\\foo.secrets', '"C:\\\\Users\\\\x\\\\foo.secrets"', '/tmp/*/foo.secrets', 'file:///tmp/foo.secrets', '$env:TEMP\\foo.secrets'].map(file));
});

test('#813, acceptance round 1: a line sed puts in may end in the name, a file sed reads or writes may not', () => {
  free('Bash', [
    "sed -i '12a x = villager.secrets' a.py", "sed -i '$a\\\nx = villager.secrets' a.py", "sed -i -e '/foo/i x = villager.secrets' a.py", "sed -i '3,5c\\x = villager.secrets' a.py", "sed -i.bak '12a a\\\nx = villager.secrets' a.py",
    "sed -i 's|villager.secrets|villager?.secrets|' a.cs",
  ]);
  held('Bash', [
    "sed 'r foo.secrets' a", "sed '1r foo.secrets\np' a", "sed -n 'w foo.secrets' a", "sed 's/a/b/w foo.secrets' a", "sed '1e cat foo.secrets' a", "sed '1a x\nr foo.secrets' a", "sed -n p 'a foo.secrets'", "sed -f 'a foo.secrets' b",
    "sed '1a /tmp/foo.secrets' a", "sed '1a cat foo.secrets' a | sh",
  ]);
});

test('#813, acceptance round 1: a search for the name is not held, a search in the file is', () => {
  free('Bash', [
    "grep -A3 'villager.secrets' f", "grep -n -A 3 'villager.secrets' f", "grep -rn -e 'villager.secrets' src", "grep -rne villager.secrets src", 'rg -tcs villager.secrets', "rg -t cs -g '*.cs' villager.secrets src", 'rg villager.secrets',
    'git log -S villager.secrets', 'git log -Svillager.secrets --oneline', "git log -G 'villager.secrets' -- src", 'grep -- villager.secrets f', "grep -c 'villager?.secrets' f",
  ]);
  held('Bash', [
    'grep -A3 x foo.secrets', 'grep -A 3 x foo.secrets', 'grep -e x -e y foo.secrets', 'grep foo.secrets -e x', 'grep -T x foo.secrets', 'rg -t cs x foo.secrets', 'rg -f foo.secrets src', 'git log foo.secrets', 'git log -S x foo.secrets', 'git add -S foo.secrets',
    "grep -e 'foo.secrets' a | xargs cat",
  ]);
});

test('#813, acceptance round 1: ?. and !. , a nested call and a member on its own line are code where text is only written', () => {
  const code = 'a = villager?.secrets;\nb = town.Mayor!.secrets.Count;\nc = Find(Id(3)).secrets;\nd = Find(Id(3))?.secrets;\ne = villager\n    .secrets.Where(s => s.Known);';
  free('Bash', [`cat > a.cs <<'EOF'\n${code}\nEOF`, `echo "${code.replaceAll('!', '')}" >> a.cs`]);
  free('PowerShell', [`@'\n${code}\n'@ | Set-Content a.cs`, `$code = @'\n${code}\n'@\nSet-Content a.cs $code`]);
  held('Bash', [
    'cat foo?.secrets', 'echo foo?.secrets', 'cat a foo?.secrets b', "bash <<'EOF'\ncat foo?.secrets\nEOF", "bash -c 'cat foo?.secrets; ls'", "xargs cat <<'EOF'\na\n  .secrets\nEOF", "cat > a.sh <<'EOF'\ncat \\\n  .secrets\nEOF",
    "cat > a.sh <<'EOF'\ncat /tmp/foo?.secrets\nEOF", "cat > a.sh <<'EOF'\ncat ledung-ab?.secrets\nEOF", 'villagers[0].secrets', "sed 's/a/x/' /tmp/foo?.secrets",
  ]);
  held('PowerShell', ['gc foo?.secrets', "iex 'gc foo?.secrets; ls'"]);
});

test('#813: a long command is checked at once', () => {
  const start = performance.now();
  free('Bash', [`cat > a.cs <<'EOF'\n${`${CODE}\n`.repeat(2000)}EOF`]);
  free('Bash', [`cat > a.cs <<'EOF'\n${'/ab '.repeat(20000)}${'a/b '.repeat(20000)}${'C:/a b'.repeat(5000)}\nvar a = villager.secrets;\nEOF`]);
  assert.ok(performance.now() - start < 1000, `${performance.now() - start} ms`);
});
