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

test('#813: a long command is checked at once', () => {
  const start = performance.now();
  free('Bash', [`cat > a.cs <<'EOF'\n${`${CODE}\n`.repeat(2000)}EOF`]);
  assert.ok(performance.now() - start < 1000, `${performance.now() - start} ms`);
});
