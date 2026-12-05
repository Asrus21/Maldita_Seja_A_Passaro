/** Compara versões "1.2.3" (ignora prefixo v e sufixos). >0 se a > b. */
export function compararVersoes(a: string, b: string): number {
  const partes = (v: string) => v.trim().replace(/^v/i, '').split(/[-+]/)[0].split('.').map((x) => parseInt(x, 10) || 0);
  const pa = partes(a);
  const pb = partes(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export interface AssetRelease {
  name: string;
  size: number;
  browser_download_url: string;
  digest?: string | null;
}

/** Escolhe o executável portátil da release (nome fixo, senão o primeiro *portable*.exe). */
export function escolherAsset(assets: AssetRelease[]): AssetRelease | null {
  return (
    assets.find((a) => a.name === 'RenomeadorNFs-portable.exe') ??
    assets.find((a) => /portable.*\.exe$/i.test(a.name)) ??
    null
  );
}
