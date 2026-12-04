/*
 * PainelMediador — confere o print do histórico do Free Fire: qual foi a última partida, se ganhou e se é a da fila.
 * O texto vem do leitor do Windows (native.ts), com a posição de cada pedaço. Não usa IA.
 */

export interface Linha { x: number; y: number; t: string; }
export interface Laudo { tipo: "vitoria" | "derrota" | "antigo" | "conferir"; ganhou: boolean; hora: string; dia: string; }

const MIN = 60_000;

/** última partida do histórico; null = não é print do histórico, ou não deu para ler com certeza */
export function ultimaPartida(l: Linha[]): { ganhou: boolean; fim: number; hora: string; dia: string; } | null {
    const horas = l.filter(x => /^\D{0,2}([01]\d|2[0-3]):[0-5]\d\D{0,2}$/.test(x.t));
    const partidas = l.flatMap(d => {
        const m = /(\d\d)\/(\d\d)\/(20\d\d)/.exec(d.t);
        if (!m) return [];
        // a hora fica logo embaixo da data; o resultado, na mesma altura, à esquerda
        const h = horas.filter(x => Math.abs(x.x - d.x) < 120 && x.y > d.y && x.y - d.y < 70).sort((a, b) => a.y - b.y)[0];
        const r = l.filter(x => x.x < d.x && Math.abs(x.y - d.y) < 35 && /^\W*(V[IÍ1]T[OÓ0]R[IÍ1]A|DERROTA)\W*$/i.test(x.t)).sort((a, b) => Math.abs(a.y - d.y) - Math.abs(b.y - d.y))[0];
        if (!h) return [];
        const hora = /\d\d:\d\d/.exec(h.t)![0], [hh, mm] = hora.split(":").map(Number);
        return [{ ganhou: r && /^\W*V/i.test(r.t), fim: new Date(+m[3], +m[2] - 1, +m[1], hh, mm).getTime(), hora, dia: `${m[1]}/${m[2]}`, y: d.y }];
    });
    const u = partidas.sort((a, b) => b.fim - a.fim)[0];
    // a primeira linha fica colada no título da tabela: se o leitor pulou ela, não dá para julgar pela seguinte
    const ys = partidas.map(x => x.y).sort((a, b) => a - b), altura = Math.min(...ys.slice(1).map((y, i) => y - ys[i]).filter(d => d > 20));
    const titulo = l.find(x => /^(RESULTADO|TEMPO|MODO|ABATE)$/i.test(x.t.trim()));
    if (!u || !titulo || !isFinite(altura) || u.y !== ys[0] || u.y - titulo.y > altura * 1.15) return null;
    // sem o resultado da linha certa, melhor não dizer nada
    return u.ganhou !== undefined ? u as any : null;
}

/** enviado = hora da mensagem; inicio = quando a partida da fila começou (se souber) */
export function conferirPrint(l: Linha[], enviado: number, inicio?: number): Laudo | null {
    const u = ultimaPartida(l);
    if (!u) return null;
    const { ganhou, hora, dia } = u, laudo = (tipo: Laudo["tipo"]): Laudo => ({ tipo, ganhou, hora, dia });
    const desde = inicio ?? enviado - 40 * MIN;
    // a partida da fila acabou depois que ela começou e antes do print
    const cabe = (t: number) => t >= desde - MIN && t <= enviado + 3 * MIN;
    if (cabe(u.fim)) return laudo(ganhou ? "vitoria" : "derrota");
    // celular em outro fuso (Manaus, Cuiabá, Acre, Noronha): pode ser esta, mas quem confere é você
    if ([-60, 60, 120].some(f => cabe(u.fim + f * MIN))) return laudo("conferir");
    return laudo("antigo");
}
