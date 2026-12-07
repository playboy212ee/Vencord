/*
 * PainelMediador — quanto cada jogador tinha que pagar e quanto pagou, do jeito que os bots escrevem.
 * Serve também para o texto lido da imagem (Quebrada e Duck AutoMed).
 */

const VALOR = "(\\d{1,3}(?:\\.\\d{3})*[,.]\\d{2})(?!\\d)";
const COBRANCA = new RegExp(`(?:valor a ser pago|precisam? pagar)[^\\d]{0,16}${VALOR}`, "i");
const RECEBIDO = new RegExp(`valor recebido[^\\d]{0,24}${VALOR}`, "i");
// o leitor às vezes lê "R$" como "RS", "R5" ou só "$"
const NA_IMAGEM = new RegExp(`(?:R\\S?\\s?[$S5§]|\\$)\\s*${VALOR}`, "i");
const QUALQUER_VALOR = /(?<![\d/.,])(\d{1,4},\d{2})(?![\d/])/; // último recurso: o único número com centavos do cartão
const SO_VALOR = /^\s*(\d{1,4},\d{2})\s*$/m; // "R$" e o número em linhas separadas
const PAGADOR = /pagador[^\p{L}]*([\p{L}][\p{L} .'-]{2,60})/iu;

const cents = (t?: string) => t ? Number(t.replace(/\D/g, "")) : undefined;

/** "Valor a ser pago: R$ 2,50" -> 250 */
export const lerCobranca = (t: string) => cents(COBRANCA.exec(t)?.[1]);

export interface Recebido { cents: number; nome?: string; pix?: "1/2" | "2/2"; }

/** confirmação de um Pix; imagem = texto lido da imagem do bot */
export function lerRecebido(t: string, imagem = false): Recebido | null {
    if (!(imagem ? /pix confirmado|pagamento aprovado|valor recebido/i : /valor recebido/i).test(t)) return null;
    const c = cents((imagem ? NA_IMAGEM.exec(t) ?? SO_VALOR.exec(t) ?? QUALQUER_VALOR.exec(t) : RECEBIDO.exec(t))?.[1]);
    if (!c) return null;
    return { cents: c, nome: PAGADOR.exec(t)?.[1].trim(), pix: /dois jogadores confirmados|dois pagaram/i.test(t) ? "2/2" : /aguardando o outro/i.test(t) ? "1/2" : undefined };
}

/** sem a cobrança do bot: o menor total entre os dois jogadores (o outro pagou diferente). undefined se só um pagou */
export function referencia(lista: Recebido[]): number | undefined {
    const por = new Map<string, number>();
    lista.forEach((r, i) => { const k = r.nome?.toLowerCase() ?? String(i); por.set(k, (por.get(k) ?? 0) + r.cents); });
    return por.size >= 2 ? Math.min(...por.values()) : undefined;
}

/** quem pagou diferente do cobrado. Soma os Pix da mesma pessoa (pagou em duas vezes, ou pagou de novo na revanche) */
export function diferencas(lista: Recebido[], cobrar: number): { nome: string; pagou: number; dif: number; }[] {
    const por = new Map<string, { nome: string; pagou: number; vezes: number; }>();
    lista.forEach((r, i) => {
        const k = r.nome?.toLowerCase() ?? String(i), x = por.get(k) ?? { nome: r.nome ?? "Jogador", pagou: 0, vezes: 0 };
        x.pagou += r.cents; x.vezes++;
        por.set(k, x);
    });
    return [...por.values()].map((x, i) => ({
        nome: x.nome, pagou: x.pagou,
        // terceiro pagador com valor pequeno é um a mais, não alguém que pagou a menos
        dif: i >= 2 && x.pagou < cobrar ? x.pagou : x.pagou - cobrar * Math.max(1, Math.min(x.vezes, Math.floor(x.pagou / cobrar)))
    })).filter(x => x.dif);
}
