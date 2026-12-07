/*
 * PainelMediador — "Responder como antes": acha uma mensagem de jogador parecida com uma que você já respondeu.
 * A comparação é feita aqui no PC (sem IA). A IA só entra quando você clica, para arrumar a sua resposta antiga.
 */

export interface Lembrada { p: string; w: string[]; r: string; g: string; em: number; }

// palavras que não dizem o assunto
const PARADAS = new Set(("a o e de da do das dos que pra pro para eu vc voce tu ele ela isso esse essa aqui ai la um uma uns no na nos nas em me te se ja so ta to tem "
    + "mano mn adm med mediador por favor pf pfv pfvr kk kkk kkkk q oq ne ok blz beleza oi ola eae salve opa bom boa dia tarde noite obg obrigado vlw valeu sim nao n s "
    + "como cmg ctg minha meu sua seu com sem mais cara deu ele dele dela eles mesmo entao ou qual quais cade").split(" "));
// gírias e abreviações que viram a mesma palavra
const TROCA: Record<string, string> = { posso: "pode", podemos: "pode", podem: "pode", pd: "pode", pod: "pode", podi: "pode", pq: "porque", tbm: "tambem", tb: "tambem", hj: "hoje", qnd: "quando", qnt: "quanto", qto: "quanto", msg: "mensagem", vdd: "verdade", "w.o": "wo", "w.o.": "wo", revanche: "rv", telinha: "tela", meet: "tela", call: "tela", "x1": "1x1", sla: "sala", print: "historico", prints: "historico", foto: "historico" };
const CURTAS = new Set(["wo", "rv", "ss", "id", "ff", "1x1", "2x2", "3x3", "4x4", "ump", "xm8", "pix"]);

/** palavras que dizem o assunto da mensagem, sem acento, gíria trocada e cortadas no começo (pagar/pago/pagamento = "paga"...) */
export function palavras(t: string): string[] {
    const limpo = t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
        .replace(/<a?:\w+:\d+>|<[@#][!&]?\d+>|https?:\/\/\S+|:\w+:/g, " ")
        .replace(/[^a-z0-9.\s]/g, " ").replace(/\.(?!o\b)/g, " ");
    const out = new Set<string>();
    for (let w of limpo.split(/\s+/)) {
        w = TROCA[w] ?? w;
        if (!w || PARADAS.has(w) || /^\d+$/.test(w) || w.length < 3 && !CURTAS.has(w)) continue;
        out.add(w.length > 4 ? w.slice(0, 4) : w);
    }
    return [...out];
}

/** 0 a 1: quanto as duas mensagens falam da mesma coisa */
export function parecida(a: string[], b: string[]): number {
    if (!a.length || !b.length) return 0;
    const B = new Set(b), comum = a.filter(x => B.has(x)).length;
    return 2 * comum / (a.length + b.length);
}

/** a resposta guardada que serve para essa mensagem (mesma org), ou null */
export function acharLembrada(lista: Lembrada[], texto: string, guildId: string, minimo = 0.6): (Lembrada & { nota: number; }) | null {
    const w = palavras(texto);
    if (!w.length) return null;
    let melhor: (Lembrada & { nota: number; }) | null = null;
    for (const l of lista) {
        if (l.g !== guildId) continue;
        const nota = parecida(w, l.w);
        // mais parecida ganha; empate fica com a mais nova
        if (nota >= minimo && (!melhor || nota > melhor.nota || nota === melhor.nota && l.em > melhor.em)) melhor = { ...l, nota };
    }
    return melhor;
}

/** guarda (ou atualiza) o par pergunta -> sua resposta; fica com as 800 mais novas */
export function guardarLembrada(lista: Lembrada[], nova: Lembrada): Lembrada[] {
    const igual = lista.findIndex(l => l.g === nova.g && l.r === nova.r && parecida(l.w, nova.w) >= 0.9);
    const out = igual >= 0 ? lista.filter((_, i) => i !== igual) : [...lista];
    out.push(nova);
    return out.slice(-800);
}
