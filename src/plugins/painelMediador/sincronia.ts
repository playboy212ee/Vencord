/*
 * PainelMediador — o mesmo painel em todos os PCs da mesma conta.
 * O painel vira uma lista de pedaços (chave -> texto). Cada PC manda só o que ele mudou e aplica o que mudou nos outros,
 * então um PC atrasado não apaga o "PAGO" que outro acabou de marcar.
 */

export type Pedacos = Record<string, string>;
export interface Fonte {
    ler(): Pedacos;
    aplicar(k: string, v: string | null, primeira: boolean): void;
    /** esse pedaço ainda vale aqui? (canal aberto e na mesma partida) */
    vale(k: string): boolean;
    /** apagar aqui apaga nos outros? (não, se o canal só sumiu deste PC) */
    podeApagar(k: string): boolean;
    trocar(corpo: { desde: number; mudancas: [string, string | null][]; }): Promise<{ cursor: number; mudancas: [string, string | null][]; } | null>;
    /** algo veio de outro PC */
    mudou(): void;
    guardar(base: Pedacos): void;
}

export class Sincronia {
    private nuvem: Record<string, string | null> = {};
    private cursor = 0;
    private rodando = false;
    private ultima = 0;
    parada = false;

    /** base = como o painel estava na última sincronia (null = este PC nunca sincronizou) */
    constructor(private f: Fonte, public base: Pedacos | null, private intervalo = 8000) { }

    async rodada() {
        if (this.rodando || this.parada) return;
        const { f, nuvem } = this;
        const primeira = !this.base;
        const antes = f.ler();
        const base = this.base ?? {};
        const sujas = primeira ? [] : [...new Set([...Object.keys(antes), ...Object.keys(base)])].filter(k =>
            antes[k] !== base[k] && nuvem[k] !== (antes[k] ?? null) && (antes[k] == null ? f.podeApagar(k) : f.vale(k)));
        if (!sujas.length && Date.now() - this.ultima < this.intervalo) return;

        // o servidor aceita até 64 KB por vez; o resto vai na próxima
        const mudancas: [string, string | null][] = [];
        let tam = 0;
        for (const k of sujas) {
            tam += new TextEncoder().encode(JSON.stringify([k, antes[k] ?? null])).length + 1;
            if (mudancas.length && (tam > 50_000 || mudancas.length >= 300)) break;
            mudancas.push([k, antes[k] ?? null]);
        }

        this.rodando = true;
        this.ultima = Date.now();
        try {
            const r = await f.trocar({ desde: this.cursor, mudancas });
            if (!r || this.parada) return;
            this.cursor = r.cursor;
            for (const [k, v] of r.mudancas) nuvem[k] = v;

            // mudou aqui enquanto esperava, ou ainda não foi enviado: não mexe
            const agora = f.ler();
            const enviadas = new Set(mudancas.map(m => m[0]));
            const faltam = new Map<string, string | undefined>();
            for (const k of sujas) if (!enviadas.has(k)) faltam.set(k, base[k]);
            for (const k of new Set([...Object.keys(agora), ...Object.keys(antes)]))
                if (agora[k] !== antes[k] && !faltam.has(k)) faltam.set(k, antes[k]);

            let aplicou = false;
            for (const k of Object.keys(nuvem)) {
                if (faltam.has(k) || nuvem[k] === (agora[k] ?? null) || !f.vale(k)) continue;
                f.aplicar(k, nuvem[k], primeira);
                aplicou = true;
            }

            let nova = f.ler();
            // primeira vez: o que só existe neste PC ainda precisa subir
            if (primeira) nova = Object.fromEntries(Object.keys(nova).filter(k => nuvem[k] != null).map(k => [k, nuvem[k]!]));
            for (const [k, v] of faltam) if (v == null || primeira) delete nova[k]; else nova[k] = v;
            this.base = nova;
            if (aplicou || sujas.length || primeira) f.guardar(nova);
            if (aplicou) f.mudou();
        } finally { this.rodando = false; }
    }
}
