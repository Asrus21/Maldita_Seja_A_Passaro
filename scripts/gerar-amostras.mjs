// Gera imagens SINTÉTICAS (dados fictícios) parecidas com os scans reais, para testes locais do pipeline.
// Uso: node scripts/gerar-amostras.mjs <pasta-destino>
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const destino = process.argv[2] ?? 'tests/fixtures/sinteticas';
fs.mkdirSync(destino, { recursive: true });
const W = 1656, H = 2339;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const t = (x, y, s, size = 22, extra = '') => `<text x="${x}" y="${y}" font-family="DejaVu Sans, Arial" font-size="${size}" ${extra}>${esc(s)}</text>`;
const mono = (x, y, s, size = 24) => `<text x="${x}" y="${y}" font-family="DejaVu Sans Mono, Courier New" font-size="${size}">${esc(s)}</text>`;
const box = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#000" stroke-width="2"/>`;
const esp = (k) => k.match(/.{1,4}/g).join(' ');

function dacte({ chaveNfe, chaveCte, canhoto, serie = '001', manuscrito, adesivo }) {
  return `
  ${box(60, 60, 1530, 150)}
  ${t(80, 100, 'RECEBEMOS DE EMPRESA FICTICIA LTDA OS PRODUTOS CONSTANTES DA NOTA FISCAL INDICADA AO LADO', 18)}
  ${t(80, 180, 'DATA DE RECEBIMENTO        IDENTIFICAÇÃO E ASSINATURA DO RECEBEDOR', 18)}
  ${box(1300, 60, 290, 150)}
  ${canhoto ? t(1320, 110, 'NF-e', 30, 'font-weight="bold"') + t(1320, 150, `Nº ${canhoto}`, 28) + t(1320, 190, `Série ${serie}`, 24) : ''}
  ${manuscrito ? `<text x="1350" y="140" font-family="DejaVu Serif" font-style="italic" font-size="46" fill="#1a3fa0" transform="rotate(-8 1350 140)">${manuscrito}</text>` : ''}
  ${box(60, 240, 1530, 120)}
  ${t(80, 290, 'DACTE', 40, 'font-weight="bold"')}
  ${t(300, 280, 'MODELO 57   SÉRIE 1   NÚMERO 000135603   FL 1/1', 22)}
  ${t(300, 320, 'PROTOCOLO DE AUTORIZAÇÃO: 135260012345678 04/12/2026', 20)}
  ${box(60, 380, 1530, 200)}
  ${t(80, 420, 'REMETENTE: EMPRESA FICTICIA LTDA   CNPJ: 00.000.000/0001-91', 20)}
  ${t(80, 460, 'DESTINATÁRIO: CLIENTE EXEMPLO   CPF: 000.000.000-00', 20)}
  ${t(80, 500, 'ENDEREÇO: RUA EXEMPLO, 123 - SAO PAULO/SP   FONE: (11) 5555-0000', 20)}
  ${box(60, 600, 1530, 140)}
  ${t(80, 630, 'CHAVES NF-E/CT-E/DC-E', 20, 'font-weight="bold"')}
  ${chaveCte ? mono(80, 670, `CT-E: ${esp(chaveCte)}`) : ''}
  ${mono(80, chaveCte ? 710 : 670, `NF-E: ${esp(chaveNfe)}`)}
  ${t(80, 800, 'Nº DOCUMENTO 000.364.671', 22)}
  ${adesivo ? `<rect x="900" y="760" width="560" height="150" fill="#fff6a8" stroke="#b9a100" transform="rotate(-3 900 760)"/>${t(930, 820, 'OCORRÊNCIA DE ENTREGA', 30, 'font-weight="bold"')}` : ''}
  `;
}

function ordemA() {
  return `
  ${box(60, 60, 1530, 90)}${t(80, 120, 'FARRAPOS TRANSPORTES (FICTÍCIO)', 34, 'font-weight="bold"')}
  ${box(60, 170, 600, 120)}${t(80, 210, 'Ordem de Coleta', 24)}${t(120, 265, '32125', 34)}
  ${box(700, 170, 500, 120)}${t(720, 210, 'Nº Nota Fiscal', 24)}${t(760, 265, "'3842", 34)}
  ${t(80, 340, 'Remetente: EMPRESA EXEMPLO   Fone: (51) 3333-0000', 22)}
  ${t(80, 380, 'Volumes: 4   Peso: 120,5 kg', 22)}
  <rect x="1000" y="420" width="560" height="140" fill="#ffe0e0" stroke="#c00"/>${t(1030, 480, 'COLETA PROGRAMADA', 34, 'font-weight="bold"')}${t(1030, 530, 'JM Transportadora', 26)}
  `;
}

function ordemB(notas, obs) {
  return `
  ${box(60, 60, 1530, 90)}${t(80, 120, 'PACIFIC LOG (FICTÍCIO) - ORDEM DE COLETA   NÚMERO: 004433-4', 28, 'font-weight="bold"')}
  ${box(60, 170, 1530, 200)}${t(80, 210, 'MERCADORIA A COLETAR', 22, 'font-weight="bold"')}
  ${t(80, 260, `NOTAS FISCAIS: ${notas}`, 26)}
  ${t(80, 310, 'VOLUMES: 3   PESO: 80 KG', 24)}
  ${box(60, 390, 1530, 120)}${t(80, 430, 'OBSERVAÇÕES', 22, 'font-weight="bold"')}${t(80, 480, obs, 26)}
  <rect x="1000" y="540" width="560" height="140" fill="#ffe0e0" stroke="#c00"/>${t(1030, 600, 'COLETA PROGRAMADA', 34, 'font-weight="bold"')}${t(1030, 650, 'JM Transportadora', 26)}
  `;
}

async function salvar(nome, corpo, { angulo = 0.8, blur = 0.6, rot180 = false } = {}) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#fbfbf8"/><g transform="rotate(${angulo} ${W / 2} 400)">${corpo}</g>
  <circle cx="400" cy="900" r="40" fill="#999" opacity="0.15"/></svg>`;
  let img = sharp(Buffer.from(svg)).flatten({ background: '#fff' });
  if (blur) img = img.blur(blur);
  let buf = await img.jpeg({ quality: 80 }).toBuffer();
  if (rot180) buf = await sharp(buf).rotate(180).jpeg({ quality: 80 }).toBuffer();
  fs.writeFileSync(path.join(destino, nome), buf);
}

const K = {
  hidro: '35261140774179000159550010000011091098582769',
  traco: '35261128474949000142550010000058931592381117',
  vini: '35261142363792000109550010000006671564391150',
  brs: '35261103746938001549550050014663961087930174',
  soems: '35261122308169000146550010000001041331562789',
  henkel: '35261102777131000105550030000751021623213095',
};
const CTE = '35261240774179000159570010001356031000000011';
await salvar('FIN-_202612041151_0001.jpg', ordemA());
await salvar('FIN-_202612041151_0002.jpg', ordemB('', '45838,45853,45833,45837'));
await salvar('FIN-_202612041151_0003.jpg', ordemB('5432', 'COLETAR ATE 17H'));
await salvar('FIN-_202612041151_0004.jpg', dacte({ chaveNfe: K.hidro }));
await salvar('FIN-_202612041151_0005.jpg', dacte({ chaveNfe: K.traco, manuscrito: '3248', adesivo: true }), { angulo: -1.6 });
await salvar('FIN-_202612041151_0006.jpg', dacte({ chaveNfe: K.vini, canhoto: '000667' }));
await salvar('FIN-_202612041151_0007.jpg', dacte({ chaveNfe: K.brs, canhoto: '001466396', serie: '005' }), { angulo: 2.2, blur: 0.9 });
await salvar('FIN-_202612041151_0008.jpg', dacte({ chaveNfe: K.soems, canhoto: '000000104' }), { rot180: true });
await salvar('FIN-_202612041151_0009.jpg', dacte({ chaveNfe: K.henkel, chaveCte: CTE }));
await salvar('FIN-_202612041151_0010.jpg', `${t(200, 300, 'PÁGINA SEM DOCUMENTO LEGÍVEL', 30)}`);
console.log('ok', destino);
