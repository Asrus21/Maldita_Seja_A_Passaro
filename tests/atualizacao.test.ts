import { describe, expect, it } from 'vitest';
import { compararVersoes, escolherAsset } from '../src/main/versao';

describe('compararVersoes', () => {
  it('ordena versões semânticas', () => {
    expect(compararVersoes('1.1.0', '1.0.0')).toBeGreaterThan(0);
    expect(compararVersoes('v1.0.10', '1.0.9')).toBeGreaterThan(0);
    expect(compararVersoes('1.0.0', 'v1.0.0')).toBe(0);
    expect(compararVersoes('1.0', '1.0.1')).toBeLessThan(0);
    expect(compararVersoes('2.0.0-beta', '1.9.9')).toBeGreaterThan(0);
  });
});

describe('escolherAsset', () => {
  const a = (name: string) => ({ name, size: 1, browser_download_url: `https://github.com/x/${name}` });
  it('prefere o nome fixo do executável portátil', () => {
    expect(escolherAsset([a('RenomeadorNFs-portable-1.1.0.exe'), a('RenomeadorNFs-portable.exe')])?.name).toBe('RenomeadorNFs-portable.exe');
    expect(escolherAsset([a('notas.txt'), a('RenomeadorNFs-portable-1.1.0.exe')])?.name).toBe('RenomeadorNFs-portable-1.1.0.exe');
    expect(escolherAsset([a('codigo.zip')])).toBeNull();
  });
});
