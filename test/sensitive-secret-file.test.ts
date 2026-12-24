// Issue #813: a command that mentions a file of locked secrets is held, as before, with one exception: the text of a
// quoted heredoc or a PowerShell here-string that goes straight to a file, where code has `villager.secrets`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchSensitive } from '../src/sessions/sensitive.ts';
import { SECRET_FILE_PATTERN, SECRET_FILE_RULE } from '../src/shared/secrets.ts';
import { CASES } from './secret-file-cases.ts';

const rule = (tool: string, input: Record<string, unknown>) => matchSensitive(tool, input)?.rule ?? null;
const free = (tool: string, commands: string[]) => { for (const c of commands) assert.equal(rule(tool, { command: c }), null, c); };
const held = (tool: string, commands: string[]) => { for (const c of commands) assert.equal(rule(tool, { command: c }), SECRET_FILE_RULE, c); };

const ID = 'c0ffee00-0000-4000-8000-000000000005';
const CODE = [
  'class Gossip {',
  "  // the villager's own; don't share \"villager.secrets\"",
  '  void Tell(Villager villager) {',
  '    var all = villager?.secrets ?? villagers[0].secrets;',
  '    this.secrets = villager.secrets.Where(s => s.Known).ToList(); // `villager.secrets`, 2*villager.secrets.Count',
  '    Say(p.secrets[0], x.secrets);',
  '    foreach (var s in villager.secrets)',
  '      Say(town.Mayor().secrets, list[0].owner.secrets);',
  '  }',
  '}',
].join('\n');
/** A heredoc whose text reads the file, so a command that runs it must be held. */
const heredoc = (line: string, after = '', body = 'cat foo.secrets') => `${line}\n${body}\nEOF\n${after}`;
const block = (body = 'gc foo.secrets') => `@'\n${body}\n'@`;

test('#813: code written to a file by a quoted heredoc is not held', () => {
  free('Bash', [
    "cat > src/Gossip.cs <<'EOF'", 'cat > src/Gossip.cs <<"EOF"', "cat >> src/Gossip.cs <<'EOF'", "cat <<'EOF' > src/Gossip.cs", "cat << 'EOF' >> src/Gossip.cs", "cat >a.cs<<'EOF'", "cat > a.cs <<-'EOF'",
    'cat > "My Game/Gossip.cs" <<\'EOF\'', "cat > 'My Game/Gossip.cs' <<'EOF'", 'cat > "$DIR/Gossip.cs" <<\'EOF\'', "cat > ${DIR}/Gossip.cs <<'EOF'", "cat > ~/town/Gossip.cs <<'EOF'", "cat > C:/town/Gossip.cs <<'EOF'",
    "tee src/Gossip.cs <<'EOF'", "tee -a src/Gossip.cs <<'EOF'", "tee src/Gossip.cs <<'EOF' > /dev/null", "tee src/Gossip.cs > /dev/null <<'EOF'",
  ].flatMap((line) => [heredoc(line, '', CODE), heredoc(line, '', CODE).trimEnd(), heredoc(line, '', CODE).replaceAll('\n', '\r\n')]));
  free('Bash', [
    // The command of the issue: two files in one go, with what often stands around them.
    `mkdir -p src && cd src # the villager's\n${heredoc("cat > A.cs <<'EOF'", '', CODE)}${heredoc("cat > B.cs <<'EOF'", '', CODE)}dotnet build 2>&1 | tail -5 && git commit -m "Add gossip function"`,
    `set -e; for d in a b; do\n${heredoc('cat > "$d/A.cs" <<\'EOF\'', 'done', CODE)}`,
    `echo "it's \${DIR}" && ${heredoc("cat > A.cs <<'EOF'", '(cd src && ls) || echo $(pwd)', CODE)}`,
  ]);
});

test('#813: code written to a file by a PowerShell here-string is not held', () => {
  const text = block(CODE);
  const commands = [
    `${text} | Set-Content src\\Gossip.cs`, `${text} | Set-Content -Path 'My Game\\Gossip.cs' -Encoding utf8`, `${text} | Out-File -FilePath a.cs -Encoding utf8 -Append`, `${text} |\n  Out-File a.cs`,
    `Set-Content a.cs ${text}`, `set-content -Path a.cs -Value ${text} -NoNewline`, `Set-Content -LiteralPath "$PWD\\a.cs" -Encoding UTF8 -Value ${text}`, `Set-Content -Value ${text} -Path a.cs`, `Out-File a.cs -InputObject ${text}`,
    `[IO.File]::WriteAllText('C:\\town\\a.cs', ${text})`, `[System.IO.File]::WriteAllText("$PWD\\a.cs", ${text}, [System.Text.Encoding]::UTF8)`, `[IO.File]::WriteAllText("$env:TEMP\\a.cs", ${text}, [Text.UTF8Encoding]::new($false))`,
    `cd town # the villager's\nif (!(Test-Path src)) { mkdir src }\n${text} | Set-Content src\\A.cs; ${text} | Set-Content src\\B.cs\ndotnet build`,
  ];
  free('PowerShell', [...commands, ...commands.map((c) => c.replaceAll('\n', '\r\n'))]);
});

// The acceptance tests' suites: all of it held as before, but for these, by their place in the group.
const WRITTEN: Record<string, number[] | 'all'> = {
  '1 heredoc | Bash': [0, 1, 2, 5, 6, 7],
  '1 PowerShell | PowerShell': [0, 1, 2],
  'info: code forms | Bash': 'all',
  'info: PowerShell writing | PowerShell': [2],
  'info: write then run | Bash': [0],
  'round 2: b here-string | PowerShell': [5],
  'round 2: b slash before | Bash': 'all',
  'round 2: code forms | Bash': 'all',
};
test('#813: every case of acceptance rounds 1 and 2 is held as before, but for a text written straight to a file', () => {
  const seen: Record<string, number> = {};
  for (const { group, tool, command } of CASES) {
    const key = `${group} | ${tool}`;
    const i = (seen[key] ??= 0);
    seen[key]!++;
    assert.ok(SECRET_FILE_PATTERN.test(command), `held before #813: ${command}`);
    const written = WRITTEN[key];
    assert.equal(rule(tool, { command }), written === 'all' || written?.includes(i) ? null : SECRET_FILE_RULE, `${key} #${i}: ${command}`);
  }
  assert.equal(CASES.length, 463);
  for (const key of Object.keys(WRITTEN)) assert.ok(seen[key], key);
});

test('#813: a mention anywhere else is held, code or not', () => {
  held('Bash', [
    'echo villager.secrets', "sed -i 's/villager.secrets/villager.hidden/' a.cs", "grep -rn 'villager.secrets' src", "printf 'villager.secrets\\n' >> a.cs", 'git commit -m "Rename villager.secrets"', 'node -e "console.log(villager.secrets)"', 'ls # villager.secrets',
    `git commit -F - <<'EOF'\nvillager.secrets\nEOF`, `cat > a.cs <<EOF\nvillager.secrets\nEOF`, `cat > a.cs <<\\EOF\nvillager.secrets\nEOF`,
    'cat foo.secrets', 'cp a.secrets b', 'wc -l < x.secrets', 'cat *.secrets', 'cat $ID.secrets', 'cat "${ID}".secrets',
    // Around a written text too.
    heredoc("cat > a.cs <<'EOF'", 'cat foo.secrets', 'x'), `cat foo.secrets\n${heredoc("cat > a.cs <<'EOF'")}`, heredoc("cat > foo.secrets <<'EOF'", '', 'x'), heredoc("tee foo.secrets <<'EOF'", '', 'x'),
  ]);
  held('PowerShell', [
    'echo villager.secrets', "Set-Content a.cs -Value 'var a = villager.secrets;'", "(gc a.cs) -replace 'villager.secrets', 'x' | Set-Content a.cs", `$code = ${block(CODE)}\nSet-Content a.cs $code`, `New-Item a.cs -Value ${block(CODE)}`,
    `${block('x')} | Set-Content a.cs; gc foo.secrets`, `gc foo.secrets\n${block()} | Set-Content a.cs`, `${block('x')} | Set-Content foo.secrets`, `[IO.File]::WriteAllText('foo.secrets', ${block('x')})`, `Set-Content a.cs @"\n$(gc foo.secrets)\n"@`,
  ]);
});

test("#813: Ledung's own names are held in a written text too, and as the file it goes to", () => {
  for (const name of [`/tmp/ledung-${ID}.secrets`, `/tmp/ledung-${ID}.env`, '/run/ledung-secrets-0a1b2c3d/x', '$CLAUDE_ENV_FILE', 'ledung-c0ffee.secrets']) {
    held('Bash', [`cat ${name}`, heredoc("cat > notes.md <<'EOF'", '', `see ${name} there`), heredoc("tee notes.md <<'EOF'", '', name), heredoc(`cat > ${name} <<'EOF'`, '', 'x'), heredoc(`cat >> "${name}" <<'EOF'`, '', 'x')]);
    held('PowerShell', [`Get-Content ${name}`, `${block(name)} | Set-Content notes.md`, `Set-Content ${name} ${block('x')}`, `[IO.File]::WriteAllText("${name}", ${block('x')})`]);
  }
});

test('#813: a heredoc that also goes to a program is held', () => {
  held('Bash', [
    heredoc("bash <<'EOF'"), heredoc("cat <<'EOF' | bash"), heredoc("cat <<'EOF' |", 'bash'), heredoc("cat <<'EOF' | (bash)"), heredoc("cat > f <<'EOF' | bash"), heredoc("tee f <<'EOF' | bash"), heredoc("tee f <<'EOF' |", 'bash'), heredoc("tee f <<'EOF' \\\n| bash"),
    heredoc("cat <<'EOF' > >(bash)"), heredoc("tee >(bash) <<'EOF'"), heredoc("cat > f <<'EOF' && bash f"), heredoc("sudo tee f <<'EOF'"), heredoc("tee f g <<'EOF'"), heredoc("cat a > f <<'EOF'"), heredoc("cat > f <<'EOF' <<'B'", 'B'),
    // What tee prints, piped on from a group around it.
    `{\n${heredoc("tee f <<'EOF'", '} | bash')}`, `for i in 1; do\n${heredoc("tee f <<'EOF'", 'done | bash')}`, `for i in 1; do\n${heredoc("tee f <<'EOF'", 'done |\n  bash')}`, `for i in 1; do\n${heredoc("tee f <<'EOF'", 'done > >(bash)')}`, `(\n${heredoc("tee f <<'EOF'", ') | bash')}`, `x=$(\n${heredoc("tee f <<'EOF'", ')')}`,
    // A file that is no file.
    `for i in 1; do\n${heredoc("cat > /dev/stdout <<'EOF'", 'done | bash')}`, heredoc("cat > '/proc/self/fd/1' <<'EOF'"), `f=/dev/stdout; for i in 1; do\n${heredoc("cat > $f <<'EOF'", 'done | bash')}`, `mkfifo p; bash < p &\n${heredoc("cat > p <<'EOF'")}`, heredoc("tee -a <<'EOF' | bash"),
    // cat is no cat.
    `cat() { bash; }\n${heredoc("cat > f <<'EOF'")}`, `function cat { bash; }\n${heredoc("cat > f <<'EOF'")}`, `shopt -s expand_aliases\nalias cat=bash\n${heredoc("cat > f <<'EOF'")}`, `exec > >(bash)\n${heredoc("tee f <<'EOF'")}`,
  ]);
});

test('#813: what only looks like a written heredoc is held', () => {
  const x = 'cat foo.secrets';
  held('Bash', [
    `echo "\ncat > f <<'EOF'\n"; ${x}; echo "\nEOF\n"`, `echo '\ncat > f <<"EOF"\n'; ${x}; echo '\nEOF\n'`, `echo "\${a:-"\ncat > f <<'EOF'\n"}"; ${x}; echo "\nEOF\n"`, `: $'\\'\ncat > f <<"EOF"\n'; ${x}; : '\nEOF\n'`, `: a#'\ncat > f <<"EOF"\n'; ${x}; : '\nEOF\n'`,
    `cat <<'A'\ncat > f <<'EOF'\nA\n${x}\n: '\nEOF\n'`, `: <<A\ncat > f <<'EOF'\nA\n${x}\n: '\nEOF\n'`, `# cat > f <<'EOF'\n${x}\nEOF`, `cat > f <<'EOF'\nx\n EOF\nEOF\n${x}`, `cat > f <<-'EOF'\nx\n\tEOF\n${x}\nEOF`, `cat > f <<'EOF'\n${x}`,
    `cat > f <<'EOF'\r\nEOF\ncat > g <<'X'\nEOF\r\n${x}\nX\n`, `bash -c "\ncat > f <<'EOF'\n${x}\nEOF\nbash f"`,
  ]);
});

test('#813: a here-string that goes anywhere else, or only looks written, is held', () => {
  const b = block(), x = 'gc foo.secrets';
  held('PowerShell', [
    `${b} | iex`, `${b} |\n  iex`, `${b} | pwsh -Command -`, `iex ${b}`, `iex (${b})`, `${b} | Set-Content f -PassThru | iex`, `Set-Content f ${b} -PassThru | iex`, `Set-Content f -PassThru ${b}`, `${b} | Set-Content f | iex`, `${b} | tee f | iex`, `Set-Content f ${b}\n| iex`, `Set-Content f ${b} -OutVariable q; iex "$q"`,
    // What PowerShell writes to that is no file on disk.
    `Set-Content function:go ${b}; go`, `${b} | Set-Content -Path 'function:go'; go`, `$p = 'function:go'; Set-Content $p ${b}; go`, `Set-Content "$d\\f" ${b}`, `Set-Content \\\\.\\pipe\\p ${b}`, `Set-Content (Join-Path a b) ${b}`,
    `function Out-File { iex "$input" }\n${b} | Out-File f`, `filter Out-File { iex $_ }\n${b} | Out-File f`, `Set-Alias Out-File iex\n${b} | Out-File f`, `\${function:Out-File} = { iex "$input" }\n${b} | Out-File f`,
    `"\nSet-Content f @'\n"; ${x}; "\n'@"`, `'\nSet-Content f @"\n'; ${x}; '\n"@'`, `'it\u2019;\nSet-Content f @'\n${x}\n'@`, `<#\nSet-Content f @'\n#> ${x} <#\n'@\n#>`, `# Set-Content f @'\n${x}\n'@`, `Set-Content f @'\nx\n\u2019@; ${x}; '\n'@'`,
    `Set-Content f ${b} + (${x})`, `[IO.File]::WriteAllText("$PWD\\f", ${b} + (${x}))`, `[IO.File]::WriteAllText("$PWD\\f", ${b}.Trim())`, `[IO.File]::AppendAllText('f', ${b})`, `${b.replaceAll("'", '"')} | Set-Content f`, `Set-Content f @'\n${x}`,
  ]);
});

test('#813: the file tools are held for a path as before, and not for what they write', () => {
  for (const tool of ['Read', 'Write', 'Edit']) assert.equal(rule(tool, { file_path: '/work/foo.secrets', content: 'x' }), SECRET_FILE_RULE, tool);
  assert.equal(rule('NotebookEdit', { notebook_path: '/work/foo.secrets' }), SECRET_FILE_RULE);
  assert.equal(rule('Grep', { pattern: 'x', path: `/tmp/ledung-${ID}.env` }), SECRET_FILE_RULE);
  assert.equal(rule('Write', { file_path: '/work/Gossip.cs', content: CODE }), null);
});

test('#813: a long command is checked at once', () => {
  const start = performance.now();
  const long = `${CODE}\n`.repeat(5000);
  free('Bash', [`echo "${'a b '.repeat(50000)}"\n${heredoc("cat > a.cs <<'EOF'", '', long)}`]);
  free('PowerShell', [`echo "${'a b '.repeat(50000)}"\n${block(long)} | Set-Content a.cs`]);
  held('Bash', [`${"cat > a.cs <<'EOF'\n".repeat(2000)}cat foo.secrets`]);
  held('PowerShell', [`${"Set-Content a.cs @'\n".repeat(2000)}gc foo.secrets`]);
  assert.ok(performance.now() - start < 1000, `${performance.now() - start} ms`);
});
