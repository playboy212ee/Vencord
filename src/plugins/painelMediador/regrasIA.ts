/*
 * PainelMediador — o que a IA precisa saber para responder: tipo da partida, canais de regras e emojis do servidor.
 */

export type TipoRegra = "geral" | "analise" | "x1" | "infinito" | "normal";
export const TIPOS_REGRA: [TipoRegra, string][] = [
    ["geral", "Regras gerais (valem sempre)"],
    ["analise", "Análise e telagem"],
    ["x1", "Só 1x1"],
    ["infinito", "Só 1x1 gelo infinito"],
    ["normal", "Só 1x1 gelo normal"]
];

export interface Modo { modo?: string; gelo?: "infinito" | "normal"; linha?: string; }

/** "1x1", "2v2", "gelo infinito"... no nome da fila ou no cartão do bot */
export function lerModo(texto: string): Modo {
    const t = texto.normalize("NFKC").toLowerCase();
    const m = t.match(/(?<![\p{L}\p{N}])([1-4])\s?(?:x|v|vs)\s?\1(?![\p{L}\p{N}])/u)?.[1]
        ?? (/(?<![\p{L}\p{N}])x1(?![\p{L}\p{N}])/u.test(t) ? "1" : undefined);
    const inf = /gelos?[^\p{L}\p{N}]*inf/u.test(t), normal = /gelos?[^\p{L}\p{N}]*norma/u.test(t);
    // a linha inteira do cartão diz mais: "3v3 Mobile ( Full Ump e Xm8 )"
    const linha = m && texto.normalize("NFKC").split("\n").find(l => new RegExp(`(?<![\\p{L}\\p{N}])(${m}\\s?(x|v|vs)\\s?${m}|x1)(?![\\p{L}\\p{N}])`, "iu").test(l))?.trim().slice(0, 80);
    return { modo: m && `${m}x${m}`, gelo: inf === normal ? undefined : inf ? "infinito" : "normal", linha };
}

/** 2x2 para cima: só as regras gerais e as de análise. 1x1: também as do gelo da partida. Sem saber o tipo: todas, com o nome de cada uma */
export function regraVale(tipo: TipoRegra, { modo, gelo }: Modo): boolean {
    if (tipo === "geral" || tipo === "analise") return true;
    if (modo && modo !== "1x1") return false;
    return tipo === "x1" || !gelo || tipo === gelo;
}

export const semMencoes = (t: string) => t.replace(/<a?:(\w+):\d+>/g, ":$1:").replace(/<(@[!&]?|#)\d+>/g, (_, x) => x === "#" ? "#canal" : "@pessoa");

/** chave Pix, CPF, telefone e e-mail não vão para a IA */
export const semDados = (t: string) => semMencoes(t)
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[dado pessoal]")
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "[dado pessoal]")
    .replace(/\d(?:[-.,/() ]{0,3}\d){9,}/g, "[dado pessoal]");

export interface Emoji { id: string; name: string; animated?: boolean; available?: boolean; }

/** ":feliz:" vira o emoji do servidor; nome que não existe some */
export const porEmojis = (t: string, lista: Emoji[]) => t.replace(/:(\w{2,32}):/g, (_, n) => {
    const e = lista.find(x => x.name === n) ?? lista.find(x => x.name.toLowerCase() === n.toLowerCase());
    return e ? `<${e.animated ? "a" : ""}:${e.name}:${e.id}>` : "";
}).replace(/ {2,}/g, " ").trim();
