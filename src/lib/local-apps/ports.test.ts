import { describe, expect, it } from 'vitest';
import { parseCommandLine, parseLsof, parseNetstat, parseProcNet } from './ports';

describe('reading who is listening', () => {
  it('reads lsof: one program with several addresses, and only those localhost reaches', () => {
    expect(parseLsof('p501\ncnode\nf20\nn*:3000\nf21\nn127.0.0.1:9229\np502\ncpostgres\nf7\nn[::1]:5432\nf8\nn127.0.0.1:5432\np503\ncnode\nf4\nn192.168.1.20:8080\n')).toEqual([
      { port: 3000, pid: 501, program: 'node' }, { port: 5432, pid: 502, program: 'postgres' }, { port: 9229, pid: 501, program: 'node' },
    ]);
    expect(parseLsof('')).toEqual([]);
  });

  it('reads Linux\'s own tables', () => {
    const row = (local: string, state: string, inode: number) => `   0: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 100 0 0 10 0`;
    expect(parseProcNet(['  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      row('0100007F:0BB8', '0A', 11), row('00000000:1F90', '0A', 12), row('1401A8C0:0050', '0A', 13), row('0100007F:0BB9', '01', 14),
      row('00000000000000000000000001000000:1435', '0A', 15), row('00000000000000000000000000000000:0051', '0A', 16), row('0000000000000000FFFF00000100007F:0052', '0A', 17), row('B80D0120000000000000000001000000:0053', '0A', 18), ''].join('\n')))
      .toEqual([{ port: 3000, inode: '11' }, { port: 8080, inode: '12' }, { port: 5173, inode: '15' }, { port: 81, inode: '16' }, { port: 82, inode: '17' }]);
  });

  it('reads what Windows started a program with', () => {
    expect(parseCommandLine('"C:\\Program Files\\nodejs\\node.exe"  C:\\tools\\firebase login --cwd="C:\\my shop"')).toEqual(['C:\\Program Files\\nodejs\\node.exe', 'C:\\tools\\firebase', 'login', '--cwd=C:\\my shop']);
    expect(parseCommandLine('')).toEqual([]);
  });

  it('reads netstat in any language', () => {
    expect(parseNetstat(['', 'Aktive Verbindungen', '', '  Proto  Lokale Adresse         Remoteadresse          Status           PID',
      '  TCP    0.0.0.0:3000           0.0.0.0:0              ABHÖREN          4312', '  TCP    [::]:3000              [::]:0                 ABHÖREN          4312',
      '  TCP    127.0.0.1:5173         0.0.0.0:0              ABHÖREN          99', '  TCP    192.168.1.20:139       0.0.0.0:0              ABHÖREN          4', '  TCP    127.0.0.1:5173         127.0.0.1:50122        HERGESTELLT      99', '  UDP    0.0.0.0:5353           *:*                                     88'].join('\r\n')))
      .toEqual([{ port: 3000, pid: 4312, program: null }, { port: 5173, pid: 99, program: null }]);
  });
});
