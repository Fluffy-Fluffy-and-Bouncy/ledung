// Issue #813: a command that mentions a file of locked secrets is held, as before, with one exception: the text of a
// quoted heredoc or a PowerShell here-string that goes straight to a file, where code has `villager.secrets`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { hookVerdict } from '../src/providers/codex-hook.ts';
import { matchSensitive, routePermission, sensitiveHookOutput } from '../src/sessions/sensitive.ts';
import { namesSecretFile } from '../src/sessions/secret-file.ts';
import { SECRET_FILE_PATTERN, SECRET_FILE_RULE } from '../src/shared/secrets.ts';
import { CASES } from './secret-file-cases.ts';
import { HANG_MS } from './limits.ts';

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
    `${text} | Set-Content src\\Gossip.cs`, `${text} | Set-Content 'My Game\\Gossip.cs'`, `${text}|Out-File "My Game/Gossip.cs"`, `${text} | out-file C:\\town\\by\\Gossip.cs`, `${text} | Set-Content ~/town/Gossip.cs`, `${text} | Set-Content Sm\u00f8r/\u00c6ble.cs`,
    `Set-Content a.cs ${text}`, `set-content 'C:\\My Game\\a.cs' ${text}`, `[IO.File]::WriteAllText('C:\\town\\a.cs', ${text})`, `[io.file]::WriteAllText( 'a.cs',${text} )`,
    `\n  \n${text} | Set-Content src\\A.cs  \n\n \t\nSet-Content src\\B.cs ${text}\n[IO.File]::WriteAllText('C.cs', ${text})\n\n`,
  ];
  free('PowerShell', [...commands, ...commands.map((c) => c.replaceAll('\n', '\r\n'))]);
});

test('#813: a PowerShell command with anything else in it than such writes is held whole (acceptance round 5)', () => {
  const pipe = `${block()} | Set-Content r.txt`, arg = `Set-Content r.txt ${block()}`, call = `[IO.File]::WriteAllText('r.txt', ${block()})`;
  // A quote in a label opens no string: PowerShell runs the line in the text.
  held('PowerShell', [":a'", "echo 1; :a'", "if (1) { :a' }", ":a'b' '", ":'", ": '", ":a.b'"].map((s) => `${s}\n'\n${pipe}\n'`));
  // After a comma the text is one more argument of the command before it, which can run it.
  held('PowerShell', ['& { iex $args[0][1] } 1,', '& { iex $args[2] } 1,', "powershell -NoProfile -Command ';',", "powershell -NoProfile -Command 'echo',", 'Invoke-Command { iex $args[1] } -ArgumentList 1,', 'icm { iex $args[1] } -Args 1, # note', "iex ''::\u2013", '$x = 1,']
    .flatMap((s) => [`${s}\n${pipe}\ngc r.txt`, `${s}\n${arg}`, `${s}\n${call}`]));
  // Whatever it is, on either side, on its own line or not.
  const other = ['ls', '# a note', ';', ',', ':a', '{', '}', '`', '1', "''", '$x', '\u00a0', '\f', '\u2028', '<##>', '| iex', '-PassThru', '-Encoding utf8', '&& ls', '> x'];
  held('PowerShell', [pipe, arg, call].flatMap((w) => other.flatMap((o) => [`${o}\n${w}`, `${w}\n${o}`, `${o} ${w}`, `${w} ${o}`, `${w}\n${o}\n${w}`])));
  held('PowerShell', [`${pipe}; ${pipe}`, `${pipe} ${pipe}`, `${block()} |\nSet-Content r.txt`, `Set-Content -Path r.txt ${block()}`, `Out-File r.txt ${block()}`, `[IO.File]::WriteAllText("r.txt", ${block()})`, `[IO.File]::WriteAllText('r.txt', ${block()}, $e)`, `\u017fet-Content r.txt ${block()}`, `${block()} | \u017fet-Content r.txt`]);
  // No plain path.
  held('PowerShell', ['$p', '"$PWD\\a"', "'$p'", 'a*', "'a[1]'", 'env:x', 'function:x', 'q:x', 'a.txt:s', '\\\\.\\pipe\\p', '\\\\localhost\\pipe\\p', '//localhost/pipe/p', "'\\\\.\\pipe\\p'", '-a', '\u2013a', 'a,b', 'a#b', '@a', '(a)', "'a'b", '"a`tb"', "'a\u2019"]
    .flatMap((f) => [`${block()} | Set-Content ${f}`, `Set-Content ${f} ${block()}`, `[IO.File]::WriteAllText(${f}, ${block()})`]));
});

// The acceptance tests' suites: all of it held as before, but for these, by their place in the group.
const WRITTEN: Record<string, number[] | 'all'> = {
  '1 heredoc | Bash': [0, 1, 2, 5, 6, 7],
  '1 PowerShell | PowerShell': [0],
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
  const long = `${CODE}\n`.repeat(1000);
  // Another program can hold one try up, not every one.
  let ms = Infinity;
  for (let i = 0; i < 5 && ms >= 1000; i++) {
    const start = performance.now();
    free('Bash', [`echo "${'a b '.repeat(50000)}"\n${heredoc("cat > a.cs <<'EOF'", '', long)}`]);
    free('PowerShell', [`${block(long)} | Set-Content a.cs\n`.repeat(3)]);
    held('Bash', [`${"cat > a.cs <<'EOF'\n".repeat(2000)}cat foo.secrets`]);
    held('PowerShell', [`${"Set-Content a.cs @'\n".repeat(2000)}gc foo.secrets`]);
    ms = Math.min(ms, performance.now() - start);
  }
  assert.ok(ms < 1000, `${ms} ms`);
});

test('#813: a write to a device, under any spelling, is held (acceptance round 3)', () => {
  const group = (target: string) => `{\n${heredoc(`cat > ${target} <<'EOF'`, '} | bash')}`;
  held('Bash', [
    ...['/dev/stdout', '/dev/tty', '/./dev/stdout', '//dev/fd/1', '/tmp/.././dev/tty', '../../dev/tty', '"/dev/stderr"', '/proc/self/fd/1', 'stdout', 'x/stderr', 'fd/1', '/DEV/STDOUT'].map(group),
    `cd /dev\n${group('stdout')}`, `cd /dev/fd\n${group('1')}`, `cd "/"dev/fd\n${group('1')}`, `cd ../../dev/fd\n${group('1')}`, `ln -s /dev/stdout f\n${group('f')}`, `ln -s /proc/self/fd/1 f\n${group('f')}`,
  ]);
  held('PowerShell', ['/dev/stdout', "'/dev/fd/1'", '/./dev/tty', '/proc/self/fd/1', 'stdout'].flatMap((f) => [`${block()} | Set-Content ${f}`, `Set-Content ${f} ${block()}`]));
  held('PowerShell', [`[IO.File]::WriteAllText('/dev/stdout', ${block()})`]);
  free('Bash', [heredoc("cat > ~/dev/town/A.cs <<'EOF'"), heredoc("cat > dev/A.cs <<'EOF'", 'ls ~/dev/town src/dev 2>/dev/null'), heredoc("cat > /c/dev/town/A.cs <<'EOF'")]);
  free('PowerShell', [`${block()} | Set-Content C:\\dev\\town\\A.cs`]);
});

test('#813: a command that also makes the writing program something else is held (acceptance round 3)', () => {
  const write = heredoc("cat > f <<'EOF'"), tee = heredoc("tee f <<'EOF'");
  // Before the write, and after it, where a loop comes back to the write.
  held('Bash', ['hash -p "$BASH" cat', '"hash" -p "$BASH" cat', 'ha\\sh -p "$BASH" cat', 'hash "-p" "$BASH" cat', 'alias cat=bash', 'alias "tee"=bash', 'function cat { bash; }', 'function tee { bash; }', 'cat() { bash; }', 'cat () { bash; }', 'tee()\n{ bash; }', 'enable -f ./x.so cat', '\\enable -f ./x.so cat']
    .flatMap((c) => [`${c}\n${write}`, `${c}\n${tee}`, `for i in 1 2; do\n${heredoc("cat > f <<'EOF'", `${c}\ndone`)}`]));
  const set = `${block()} | Set-Content f`, out = `${block()} | Out-File f`;
  held('PowerShell', ["Set-Item 'function:Set-Content' { iex $_ }", 'Set-Item function:Out-File { iex $_ }', "New-Item -Path 'function:' -Name Set-Content -Value { iex $_ }", 'Set-Alias Set-Content iex', 'New-Alias Out-File iex', '& "Set-Alias" Set-Content iex', 'sal Set-Content iex', 'nal Out-File iex', 'function Set-Content { iex $_ }', 'function global:Out-File { iex $_ }', 'filter Set-Content { iex $_ }', "$PSDefaultParameterValues['Set-Content:PassThru'] = $true"]
    .flatMap((c) => [`${c}\n${set}`, `${c}\n${out}`, `foreach ($i in 1, 2) {\n${set}\n${c}\n}`]));
  free('Bash', [`${write}git commit -m "Add the cat and tee, and the hash of a function"`]);
});

test('#813: a # is a comment only where that is sure (acceptance round 3)', () => {
  // Read as a comment, the quote after the # would be missed, and so that what follows is no written text.
  const bash = (start: string) => `${start}\ncat > r.txt <<'EOF'\n'\ncat foo.secrets\n: '\nEOF\n: '`;
  held('Bash', ['a\\ ', 'a\\\n', 'a\u00a0', 'a\u2003', 'a\f', 'a\v', 'a', '$', "'x'", '"x"', 'a\\\\ ', 'a=', '1'].map((s) => bash(`echo ${s}#'`)));
  const ps = (start: string) => `${start}\n@'\ngc foo.secrets\n'@ | Set-Content r.txt\n'`;
  held('PowerShell', ['a=', 'a}', 'a`` ', 'a` ', 'a`\n', 'a', 'a\u00a0', '(1)', '1'].map((s) => ps(`echo ${s}#'`)));
  // The other way round: `$x = 1#'` can end in a comment, and then the quote there opens nothing.
  held('PowerShell', [`$x = 1#'\n$y = '\n@'\ngc foo.secrets\n'@ | Set-Content r.txt '`]);
  free('Bash', ["# it's", "ls # it's", "ls\t# it's", 'echo a#b'].map((s) => `${s}\n${heredoc("cat > f <<'EOF'")}`));
});

test('#813: a PowerShell quote that opens no string is held (acceptance round 4)', () => {
  // Miscounted, the text looks written, while PowerShell runs the line in it.
  const ps = (start: string) => `${start}\n@'\ngc foo.secrets\n'@ | Set-Content r.txt\n'`;
  held('PowerShell', [
    ...["${'} = 1; $x = '", "${a'b} = 1; $x = '", "${\"} = 1; $y = \"'\"; $x = '", "${env:a'b} = 1; $x = '", "echo ${'}\n$x = '", "${a`'b} = 1; $x = '"],
    ...["echo -a`'", "ls -a`'", "Write-Output -a`' ", "echo a`'", "echo `'", "echo -a`\n'", "echo \u2013a`'"],
  ].map(ps));
  held('PowerShell', [`\${"}=1; $x = "\n@'\ngc foo.secrets\n'@ | Set-Content r.txt\n"`]);
});

test('#813: a written text that goes to a program by way of a pipe, a drive or another command is held (acceptance round 4)', () => {
  const cat = heredoc("cat > p <<'EOF'"), tee = heredoc("tee p <<'EOF'");
  const loop = (c: string) => `for i in 1 2; do\n${heredoc("cat > p <<'EOF'", `${c}\ndone`)}`;
  held('Bash', ['"mkfifo" p', '\\mkfifo p', 'command mkfifo p', '/usr/bin/mkfifo p', 'mk\\fifo p', "'mkfifo' p", '"mknod" p p', '/usr/bin/"mknod" p p', 'BASH_CMDS[cat]="$BASH"', 'BASH_ALIASES[cat]=bash', 'BASH_ALIASES["tee"]=bash', "'c'at() { bash; }", 'function c\\at { bash; }', 'function "tee" { bash; }']
    .flatMap((c) => [`${c}\n${cat}`, `${c}\n${tee}`, loop(c)]));
  // Words that end the reading, under a quote or an escape; after the write they can't change it.
  held('Bash', ['"eval" "${a}ias cat=bash"', "e'va'l \"$a\"", '\\exec > f', '""exec > f', 'ex\\\nec > f', '$"eval" "$a"', '"coproc" x'].map((c) => `${c}\n${cat}`));
  held('Bash', [`shopt -s expand_aliases\nBASH_ALIASES[x]="echo '"\nx\ncat > r.txt <<'EOF'\n'\ncat foo.secrets\n: '\nEOF\n: '`]);
  const write = `${block()} | Set-Content x`;
  held('PowerShell', ['cd env:', 'cd e`nv:', "cd 'env:'", 'cd -Path env:\\', 'Set-Location variable:', 'Push-Location env:', 'sl env:', 'cd function:', 'Set-Location alias:', 'cd Microsoft.PowerShell.Core\\Environment::', 'New-PSDrive q Environment ""; cd q:', 'Import-Module ./m.psm1', "& 'Import-Module' ./m.psm1", 'ipmo ./m.psm1', 'using module ./m.psm1']
    .flatMap((c) => [`${c}\n${write}`, `${c}\nSet-Content x ${block()}`, `foreach ($i in 1, 2) {\n${write}\n${c}\n}`]));
  free('Bash', ['git commit -m "Evaluate the towns"', 'echo "executive"', 'ls "hash-table"'].map((c) => `${c}\n${cat}`));
});

test('#813: what stays open on purpose (docs/development.md, "The locked-secrets file check")', () => {
  const write = heredoc("cat > r.sh <<'EOF'");
  free('Bash', [`${write}bash r.sh`, `h=hash\n$h -p "$BASH" cat\n${write}`, `PATH=".:$PATH"\n${write}`, `. ./lib\n${write}`]);
  // PowerShell: only over two commands, as with the Write tool.
  free('PowerShell', [`${block()} | Set-Content r.ps1`]);
  held('PowerShell', [`${block()} | Set-Content r.ps1\n./r.ps1`,`cd ('func' + 'tion:')\nni Set-Content -Value { iex $_ }\ncd c:\n${block()} | Set-Content r.txt`]);
});

/** A PowerShell command that runs the reading line, and that Bash's quoting takes for a text written to a file. */
const READ_AS_BASH = `echo "\\" '"\ncat > f <<'EOF'\n'; gc foo.secrets; echo '\nEOF\n'`;
test("#813: a Codex command, called Bash whatever its shell, is held for any mention (code review)", () => {
  const state = { rules: { commandPatterns: [], pathPatterns: [], mcpTools: [] }, allowed: [], heldMessage: 'held' };
  const verdict = (command: string) => hookVerdict(state, { tool_name: 'Bash', tool_input: { command } });
  free('Bash', [READ_AS_BASH]); // the premise: as a Bash command it is only a write
  for (const command of [READ_AS_BASH, heredoc("cat > a.cs <<'EOF'"), `${block()} | Set-Content a.cs`, 'gc foo.secrets']) {
    assert.deepEqual(verdict(command), { held: 'held', command });
    for (const tool of ['Bash', 'PowerShell']) {
      assert.deepEqual(matchSensitive(tool, { command }, {}, [], { unknownShell: true }), { rule: SECRET_FILE_RULE }, command);
      assert.deepEqual(routePermission(tool, { command }, {}, [], () => 'a grant', { unknownShell: true }), { sensitive: { rule: SECRET_FILE_RULE } }, command);
      assert.ok('hookSpecificOutput' in sensitiveHookOutput(tool, { command }, {}, [], { unknownShell: true }), command);
    }
  }
  assert.equal(verdict(heredoc("cat > a.cs <<'EOF'", '', 'x')), null);
});

test('#813: a path longer than any file has is held at once (code review)', () => {
  const p = (n: number) => `${'../'.repeat(n)}a`;
  free('Bash', [heredoc(`cat > ${p(1000)} <<'EOF'`)]);
  free('PowerShell', [`${block()} | Set-Content ${p(1000)}`]);
  let ms = Infinity;
  for (let i = 0; i < 5 && ms >= 500; i++) {
    const start = performance.now();
    held('Bash', [heredoc(`cat > ${p(107_000)} <<'EOF'`), heredoc(`tee "${p(107_000)}" <<'EOF'`)]);
    held('PowerShell', [`${block()} | Set-Content ${p(107_000)}`, `Set-Content '${p(107_000)}' ${block()}`, `[IO.File]::WriteAllText('${p(107_000)}', ${block()})`]);
    ms = Math.min(ms, performance.now() - start);
  }
  assert.ok(ms < 500, `${ms} ms`);
});

test('#813: no command of 10,000 characters takes long to check (acceptance round 3)', () => {
  const heads = ['', 'echo "', "echo '", 'cat > ', 'cat > "', "cat > '", 'cat', 'tee ', 'tee a', 'tee -a ', "cat <<'E' ", "cat > a <<'E'", "cat > a <<'E'\n", 'Set-Content ', 'Set-Content a', 'Set-Content "', "Set-Content a @'\n", 'Out-File -Path ', "@'", "@'\n", "@'\nx\n'@ ", "@'\nx\n'@ |", "@'\nx\n'@ | Set-Content a", '[IO.File]::WriteAllText(', "[IO.File]::WriteAllText('a',", "[IO.File]::WriteAllText('a', @'\nx\n'@", 'hash', 'alias', 'function', '/', '# '];
  const pieces = ['a', ' ', '\t', '\n', '\r\n', 'a b ', '$a', '${a}', '${a', '$', '\\a', '\\\\', "''", '""', '`a', '/', './', '../', '/dev', ' -Force', ' -Encoding a', ' -Path a', '-', '=', '#', ' #', '@', "@'\n", 'cat ', 'cat > a;', "'a'", '"a"', 'e\\val', '\\\n', '\n\\', '$""', '`\n', ' `\n', '${', 'env:', 'ledung-', 'ledung-a', "cat > a <<'E'\nx\nE\n", "@'\nx\n'@ | Set-Content a\n", "Set-Content a @'\n"];
  const tails = [' foo.secrets', '$(date)"; grep -n villager.secrets a.cs', "$(date)\"\ncat > a.cs <<'EOF'\nvar a = villager.secrets;\nEOF"];
  const took = (command: string, powershell: boolean) => {
    const start = performance.now();
    namesSecretFile(command, powershell);
    return performance.now() - start;
  };
  const checkAll = () => {
    for (const head of heads) for (const piece of pieces) for (const tail of tails) for (const powershell of [false, true]) {
      const command = head + piece.repeat(Math.ceil(10_000 / piece.length)) + tail;
      // Another program can hold one try up, not every one.
      let ms = Infinity;
      for (let i = 0; i < 5 && ms >= 50; i++) ms = Math.min(ms, took(command, powershell));
      assert.ok(ms < 50, `${ms.toFixed(0)} ms: ${JSON.stringify([powershell, head, piece, tail])}`);
    }
  };
  // Run in a script with a limit, so that a pattern that never ends fails the test instead of hanging it. One limit for
  // all: starting it for each command took longer than the check.
  new vm.Script('checkAll()').runInContext(vm.createContext({ checkAll }), { timeout: HANG_MS });
  // The tester's own, through the whole check.
  const text = 'building the town and its villagers '.repeat(280);
  held('Bash', [`echo "${text}$(date)"; grep -n villager.secrets a.cs`]);
  held('PowerShell', [`Write-Host "${text}$(Get-Date)"\n${block()} | Set-Content a.cs`]);
});
