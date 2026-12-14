import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNetstatOwner, parseTasklistName, portOwner } from './port-owner.ts';
import type { RunResult } from './port-owner.ts';

const NETSTAT = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1048
  TCP    0.0.0.0:14317          0.0.0.0:0              LISTENING       1111
  TCP    127.0.0.1:4317         0.0.0.0:0              LISTENING       4242
  TCP    127.0.0.1:4317         127.0.0.1:52000        ESTABLISHED     4242
  TCP    127.0.0.1:52000        127.0.0.1:4317         ESTABLISHED     9000
  TCP    192.168.1.5:49700      203.0.113.7:4317       ESTABLISHED     9100
`;

const NETSTAT_RU = `
Активные подключения

  Имя    Локальный адрес        Внешний адрес          Состояние       PID
  TCP    0.0.0.0:445            0.0.0.0:0              ПРОСЛУШИВАЕТСЯ  4
  TCP    0.0.0.0:4317           0.0.0.0:0              ПРОСЛУШИВАЕТСЯ  5120
`;

const NETSTAT_V6 = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    [::]:135               [::]:0                 LISTENING       1048
  TCP    [::]:4317              [::]:0                 LISTENING       7000
  TCP    [::1]:4317             [::1]:52001            ESTABLISHED     7000
`;

test('netstat: строка прослушивания 127.0.0.1:порт даёт pid, чужие порты и установленные соединения не мешают', () => {
  assert.equal(parseNetstatOwner(NETSTAT, 4317), 4242);
  assert.equal(parseNetstatOwner(NETSTAT, 135), 1048);
  assert.equal(parseNetstatOwner(NETSTAT, 14317), 1111);
});

test('netstat: удалённый адрес с нашим портом не считается, свободный порт — null', () => {
  assert.equal(parseNetstatOwner(NETSTAT, 52000), null);
  assert.equal(parseNetstatOwner(NETSTAT, 49700), null);
  assert.equal(parseNetstatOwner(NETSTAT, 9999), null);
  assert.equal(parseNetstatOwner('', 4317), null);
});

test('netstat: на русской Windows слушающий порт узнаётся по удалённому 0.0.0.0:0, а не по слову LISTENING', () => {
  assert.equal(parseNetstatOwner(NETSTAT_RU, 4317), 5120);
  assert.equal(parseNetstatOwner(NETSTAT_RU, 445), 4);
});

test('netstat: IPv6 [::]:порт слушает с удалённым [::]:0', () => {
  assert.equal(parseNetstatOwner(NETSTAT_V6, 4317), 7000);
  assert.equal(parseNetstatOwner(NETSTAT_V6, 135), 1048);
});

test('netstat: UDP-строки и заголовок не читаются', () => {
  const text = '  UDP    0.0.0.0:4317          *:*                                    3333\r\n  Proto  Local Address          Foreign Address        State           PID\r\n';
  assert.equal(parseNetstatOwner(text, 4317), null);
});

test('netstat: строки с \\r\\n читаются', () => {
  assert.equal(parseNetstatOwner(NETSTAT.replaceAll('\n', '\r\n'), 4317), 4242);
});

test('tasklist: имя процесса — первое поле csv, «нет задач» — null', () => {
  assert.equal(parseTasklistName('"node.exe","4242","Console","1","52 345 K"\r\n'), 'node.exe');
  assert.equal(parseTasklistName('"My, App.exe","7","Services","0","1 K"\n'), 'My, App.exe');
  assert.equal(parseTasklistName('INFO: No tasks are running which match the specified criteria.\r\n'), null);
  assert.equal(parseTasklistName(''), null);
});

interface Call {
  bin: string;
  args: string[];
}

function fakeRun(answers: Record<string, string>, calls: Call[]) {
  return async (bin: string, args: string[]): Promise<RunResult> => {
    calls.push({ bin, args });
    const name = Object.keys(answers).find(key => bin.endsWith(key));
    return name === undefined ? { code: 1, stdout: '', stderr: '' } : { code: 0, stdout: answers[name], stderr: '' };
  };
}

test('portOwner на Windows: netstat и tasklist по полному пути, фильтр одним аргументом', async () => {
  const calls: Call[] = [];
  const run = fakeRun({ 'netstat.exe': NETSTAT, 'tasklist.exe': '"node.exe","4242","Console","1","52 345 K"\r\n' }, calls);
  assert.deepEqual(await portOwner('win', 4317, run, { SystemRoot: 'D:\\Win' }), { pid: 4242, command: 'node.exe' });
  assert.deepEqual(calls, [
    { bin: 'D:\\Win\\System32\\netstat.exe', args: ['-ano', '-p', 'tcp'] },
    { bin: 'D:\\Win\\System32\\tasklist.exe', args: ['/fi', 'PID eq 4242', '/fo', 'csv', '/nh'] },
  ]);
});

test('portOwner на Windows: порта нет в tcp — смотрит tcpv6; нигде нет — null', async () => {
  const calls: Call[] = [];
  const run = async (bin: string, args: string[]): Promise<RunResult> => {
    calls.push({ bin, args });
    if (bin.endsWith('netstat.exe')) return { code: 0, stdout: args.includes('tcpv6') ? NETSTAT_V6 : NETSTAT_RU, stderr: '' };
    return { code: 0, stdout: '"python.exe","7000","Console","1","9 K"\r\n', stderr: '' };
  };
  assert.deepEqual(await portOwner('win', 4317, run, {}), { pid: 5120, command: 'python.exe' });
  calls.length = 0;
  assert.deepEqual(await portOwner('win', 4999, run, {}), null);
  assert.deepEqual(calls.map(call => call.args.at(-1)), ['tcp', 'tcpv6']);
  const v6 = await portOwner('win', 4317, async (bin, args) => (bin.endsWith('netstat.exe') ? { code: 0, stdout: args.includes('tcpv6') ? NETSTAT_V6 : '', stderr: '' } : run(bin, args)), {});
  assert.equal(v6?.pid, 7000);
});

test('portOwner на Windows: сбой tasklist оставляет pid без имени, сбой netstat — null', async () => {
  const noName = fakeRun({ 'netstat.exe': NETSTAT }, []);
  assert.deepEqual(await portOwner('win', 4317, noName, {}), { pid: 4242, command: '' });
  assert.equal(await portOwner('win', 4317, fakeRun({}, []), {}), null);
});

test('portOwner на маке: lsof даёт pid, ps — команду', async () => {
  const calls: Call[] = [];
  const run = fakeRun({ lsof: '4242\n', ps: '/usr/local/bin/node server/main.ts\n' }, calls);
  assert.deepEqual(await portOwner('mac', 4317, run, {}), { pid: 4242, command: '/usr/local/bin/node server/main.ts' });
  assert.deepEqual(calls, [
    { bin: 'lsof', args: ['-t', '-iTCP:4317', '-sTCP:LISTEN'] },
    { bin: 'ps', args: ['-o', 'command=', '-p', '4242'] },
  ]);
  assert.equal(await portOwner('mac', 4317, fakeRun({ lsof: '\n' }, []), {}), null);
});
