/*
 * PainelMediador — confere o print do histórico do Free Fire: qual foi a última partida, se ganhou e se é a da fila.
 * O texto vem do leitor do Windows (native.ts), com a posição de cada pedaço. Não usa IA.
 */

export interface Linha { x: number; y: number; t: string; }
export interface Laudo { tipo: "vitoria" | "derrota" | "antigo" | "conferir"; ganhou: boolean; hora: string; dia: string; fim: number; }

const MIN = 60_000;

const DATA = /(?<!\d)([0-3]\d)[/1]([01]\d)[/1](20\d\d)(?!\d)/;                 // a barra às vezes é lida como 1
const HORA = /^\D{0,2}([01]\d|2[0-3])\D?([0-5]\d)\D{0,2}$/;                    // e os dois-pontos às vezes somem
const RESULTADO = /^\W*(?:[Q0O]\W+)?(V[IÍ1]T[OÓÔ0]R[IÍ1]A|V[I1)]CT[O0]R(?:Y|IA)|DERROTA|[DO]EFEAT)\W*$/i; // o troféu às vezes vira Q

/** última partida do histórico; null = não é print do histórico, ou não deu para ler com certeza */
export function ultimaPartida(l: Linha[]): { ganhou: boolean; fim: number; hora: string; dia: string; } | null {
    const datas = l.filter(x => DATA.test(x.t)).sort((a, b) => a.y - b.y), [d] = datas;
    const titulo = l.find(x => /^(RESULTADO|TEMPO|MODO|ABATE|RESULT|TIME|MODE|ELIMINATIONS|TIEMPO)$/i.test(x.t.trim()));
    if (!d || !titulo) return null;
    const horas = l.filter(x => x.y > titulo.y && Math.abs(x.x - d.x) < 150 && HORA.test(x.t)), resultados = l.filter(x => x.y > titulo.y + 5 && x.x < d.x && RESULTADO.test(x.t));
    // altura de uma linha: o menor espaço entre duas datas, duas horas ou dois resultados
    const altura = Math.min(...[datas, horas, resultados].flatMap(c => { const ys = c.map(x => x.y).sort((a, b) => a - b); return ys.slice(1).map((y, i) => y - ys[i]); }).filter(x => x > 20));
    if (!isFinite(altura)) return null;
    // a partida mais nova é a primeira linha, colada no título. Se o leitor pulou ela, não dá para julgar pela seguinte
    if (d.y <= titulo.y || d.y - titulo.y > altura * 1.05 || [...horas, ...resultados].some(x => x.y < d.y - altura * .4)) return null;
    // a hora fica logo embaixo da data; o resultado, na mesma altura, à esquerda
    const hora = horas.filter(x => x.y > d.y && x.y - d.y < altura * .5).sort((a, b) => a.y - b.y)[0];
    const res = resultados.filter(x => Math.abs(x.y - d.y) < altura * .4).sort((a, b) => Math.abs(a.y - d.y) - Math.abs(b.y - d.y))[0];
    if (!hora || !res) return null;
    const [, dia, mes, ano] = DATA.exec(d.t)!, [, hh, mm] = HORA.exec(hora.t)!;
    return { ganhou: /^V/i.test(RESULTADO.exec(res.t)![1]), fim: new Date(+ano, +mes - 1, +dia, +hh, +mm).getTime(), hora: `${hh}:${mm}`, dia: `${dia}/${mes}` };
}

/** enviado = hora da mensagem; inicio = quando a partida da fila começou (se souber) */
export function conferirPrint(l: Linha[], enviado: number, inicio?: number): Laudo | null {
    const u = ultimaPartida(l);
    if (!u) return null;
    const { ganhou, hora, dia } = u, laudo = (tipo: Laudo["tipo"]): Laudo => ({ tipo, ganhou, hora, dia, fim: u.fim });
    const desde = inicio ?? enviado - 40 * MIN;
    // a partida da fila acabou depois que ela começou e antes do print
    const cabe = (t: number) => t >= desde - MIN && t <= enviado + 3 * MIN;
    if (cabe(u.fim)) return laudo(ganhou ? "vitoria" : "derrota");
    // celular em outro fuso (Manaus, Cuiabá, Acre, Noronha): pode ser esta, mas quem confere é você
    if ([-60, 60, 120].some(f => cabe(u.fim + f * MIN))) return laudo("conferir");
    return laudo("antigo");
}
