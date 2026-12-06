/*
 * PainelMediador — janela do ".config": todas as opções do plugin num lugar só, com busca e temas de cor.
 * Sem nada do Vencord, para dar para testar sozinha no navegador. Texto de fora entra por textContent.
 */

export interface OpcaoConfig {
    chave: string;
    tipo: "bool" | "texto" | "numero";
    descricao: string;
    valor: any;
    padrao: any;
}

export interface AmbienteConfig {
    opcoes(): OpcaoConfig[];
    mudar(chave: string, valor: any): void;
    tema(): string;                 // cor de destaque atual (#rrggbb); "" = cores originais
    mudarTema(cor: string): void;
    /** etiquetas dos canais: esconder e renomear cada uma */
    etiquetas?(): { tipo: string; padrao: string; descricao: string; off: boolean; nome: string; }[];
    mudarEtiqueta?(tipo: string, x: { off?: boolean; nome?: string; }): void;
    /** o que hoje é por org, por canal ou por lista (vitória, W.O., sala, regras, filas vigiadas...) */
    extras?(): SecaoExtra[];
}

export type CampoExtra =
    | { tipo: "texto"; valor: string; placeholder?: string; titulo?: string; mudar(v: string): void; }
    | { tipo: "escolha"; valor: string; opcoes: [string, string][]; titulo?: string; mudar(v: string): void; }
    | { tipo: "botao"; rotulo: string; perigo?: boolean; acao(): void; }
    | { tipo: "info"; texto: string; }
    | { tipo: "emoji"; titulo?: string; valor: string; opcoes: { codigo: string; nome: string; img?: string; }[]; mudar(v: string): void; };
export interface LinhaExtra { nome: string; descricao?: string; campos: CampoExtra[]; }
export interface SecaoExtra { titulo: string; ajuda?: string; vazio?: string; linhas: LinhaExtra[]; }

/** temas prontos: um clique troca a cor de destaque do painel inteiro */
export const TEMAS: [string, string][] = [
    ["Original", ""], ["Roxo", "#a78bfa"], ["Azul", "#60a5fa"], ["Verde", "#46d98b"], ["Amarelo", "#f6c453"],
    ["Laranja", "#fb923c"], ["Vermelho", "#f87171"], ["Rosa", "#f472b6"], ["Ciano", "#22d3ee"], ["Branco", "#e5e7eb"]
];

const corOk = (c: unknown) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c.trim());

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", ...filhos: (Node | string | null | undefined | false)[]) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.append(...filhos.filter((f): f is Node | string => !!f));
    return e;
}

/** nome da opção para mostrar: "corPagar" -> "Cor pagar" (a descrição é o principal) */
const nomeBonito = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, c => c.toUpperCase()).toLowerCase().replace(/^./, c => c.toUpperCase());

export function abrirConfig(amb: AmbienteConfig) {
    document.querySelector(".pmcfg-fundo")?.remove();
    const fundo = el("div", "pmcfg-fundo");
    const card = el("div", "pmcfg-card");
    fundo.append(card);
    const fechar = () => { fundo.remove(); document.removeEventListener("keydown", tecla, true); };
    const tecla = (ev: KeyboardEvent) => { if (ev.key === "Escape") { ev.stopPropagation(); fechar(); } };
    document.addEventListener("keydown", tecla, true);
    fundo.addEventListener("mousedown", ev => { if (ev.target === fundo) fechar(); });

    const x = el("button", "pmcfg-x", "✕");
    x.title = "Fechar (Esc)";
    x.onclick = fechar;
    card.append(el("div", "pmcfg-topo", el("div", "", el("div", "pmcfg-tit", "Configurar o painel"), el("div", "pmcfg-sub", "Tudo salva sozinho na hora. Digite .config em qualquer canal para abrir de novo.")), x));

    /* ---------- tema ---------- */
    const livre = el("input", "pmcfg-cor");
    livre.type = "color";
    livre.title = "Escolher qualquer cor";
    const hex = el("input", "pmcfg-in pmcfg-hex");
    hex.placeholder = "#a78bfa";
    hex.maxLength = 7;
    const amostras = el("div", "pmcfg-temas");
    const marcar = () => {
        const atual = amb.tema().toLowerCase();
        livre.value = atual || "#a78bfa"; hex.value = atual;
        card.style.setProperty("--pmcfg-acc", atual || "#a78bfa");
        amostras.querySelectorAll("button").forEach(b => b.classList.toggle("pmcfg-sel", (b as HTMLElement).dataset.cor === atual));
    };
    const aplicar = (c: string) => { if (c && !corOk(c)) return; amb.mudarTema(c.toLowerCase()); marcar(); };
    for (const [nome, cor] of TEMAS) {
        const b = el("button", "pmcfg-tema", el("span", "pmcfg-bola"), nome);
        b.dataset.cor = cor;
        (b.firstChild as HTMLElement).style.background = cor || "conic-gradient(#a78bfa, #23a55a, #f0b232, #f23f43, #5865f2, #a78bfa)";
        b.onclick = () => aplicar(cor);
        amostras.append(b);
    }
    livre.oninput = () => aplicar(livre.value);
    hex.onchange = () => { const v = hex.value.trim(); aplicar(!v ? "" : v.startsWith("#") ? v : "#" + v); };
    card.append(el("div", "pmcfg-bloco", el("div", "pmcfg-h", "Cor do painel"), amostras, el("div", "pmcfg-linha", livre, hex, el("span", "pmcfg-sub", "ou escolha qualquer cor"))));

    /* ---------- busca + opções ---------- */
    const busca = el("input", "pmcfg-in pmcfg-busca");
    busca.placeholder = "Procurar opção (ex: cor, pix, vitória, alerta…)";
    const lista = el("div", "pmcfg-lista");
    const nav = el("div", "pmcfg-nav");
    card.append(busca, nav, lista);

    const linha = (o: OpcaoConfig) => {
        const nome = el("div", "pmcfg-nome", o.descricao || nomeBonito(o.chave));
        const info = el("div", "pmcfg-info", nome, el("div", "pmcfg-chave", nomeBonito(o.chave)));
        let campo: HTMLElement;
        if (o.tipo === "bool") {
            const t = el("button", "pmcfg-chave-liga" + (o.valor ? " pmcfg-on" : ""));
            t.setAttribute("role", "switch");
            t.setAttribute("aria-checked", String(!!o.valor));
            t.setAttribute("aria-label", o.descricao);
            t.onclick = () => {
                const v = !t.classList.contains("pmcfg-on");
                t.classList.toggle("pmcfg-on", v);
                t.setAttribute("aria-checked", String(v));
                amb.mudar(o.chave, v);
            };
            campo = t;
        } else if (o.tipo === "texto" && (corOk(o.valor) || corOk(o.padrao))) {
            const c = el("input", "pmcfg-cor"), h = el("input", "pmcfg-in pmcfg-hex");
            c.type = "color"; c.value = corOk(o.valor) ? o.valor : o.padrao; h.value = String(o.valor ?? "");
            c.oninput = () => { h.value = c.value; amb.mudar(o.chave, c.value); };
            h.onchange = () => { if (corOk(h.value)) { c.value = h.value; amb.mudar(o.chave, h.value.trim()); } };
            campo = el("div", "pmcfg-linha", c, h);
        } else {
            const longo = o.tipo === "texto" && (String(o.valor ?? "").length > 40 || String(o.valor ?? "").includes("\n"));
            const i = longo ? el("textarea", "pmcfg-in pmcfg-area") : el("input", "pmcfg-in");
            if (i instanceof HTMLInputElement && o.tipo === "numero") { i.type = "number"; i.inputMode = "decimal"; }
            i.value = String(o.valor ?? "");
            i.setAttribute("aria-label", o.descricao);
            i.onchange = () => amb.mudar(o.chave, o.tipo === "numero" ? Number(i.value) || 0 : i.value);
            campo = i;
        }
        const volta = el("button", "pmcfg-volta", "↺");
        volta.title = "Voltar ao padrão";
        volta.onclick = () => { amb.mudar(o.chave, o.padrao); desenhar(); };
        const l = el("div", "pmcfg-op" + (o.tipo !== "bool" ? " pmcfg-op-larga" : ""), info, el("div", "pmcfg-campo", campo, volta));
        l.dataset.busca = `${o.chave} ${o.descricao}`.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
        return l;
    };

    /** etiqueta: amostra com o nome atual, campo para renomear e chave para mostrar/esconder */
    const linhaEtiqueta = (e: { tipo: string; padrao: string; descricao: string; off: boolean; nome: string; }) => {
        const amostra = el("span", "pmcfg-etq" + (e.off ? " pmcfg-etq-off" : ""), e.nome || e.padrao || e.tipo);
        const nome = el("input", "pmcfg-in pmcfg-etq-nome");
        nome.placeholder = e.padrao || "sem texto fixo";
        nome.value = e.nome;
        nome.maxLength = 24;
        nome.disabled = !e.padrao;
        nome.setAttribute("aria-label", `Nome da etiqueta ${e.padrao || e.tipo}`);
        nome.oninput = () => { amostra.textContent = nome.value.trim() || e.padrao || e.tipo; };
        nome.onchange = () => amb.mudarEtiqueta?.(e.tipo, { nome: nome.value.trim() });
        const t = el("button", "pmcfg-chave-liga" + (e.off ? "" : " pmcfg-on"));
        t.setAttribute("role", "switch");
        t.setAttribute("aria-checked", String(!e.off));
        t.setAttribute("aria-label", `Mostrar etiqueta ${e.padrao || e.tipo}`);
        t.title = "Mostrar / esconder";
        t.onclick = () => {
            const on = !t.classList.contains("pmcfg-on");
            t.classList.toggle("pmcfg-on", on);
            t.setAttribute("aria-checked", String(on));
            amostra.classList.toggle("pmcfg-etq-off", !on);
            amb.mudarEtiqueta?.(e.tipo, { off: !on });
        };
        const volta = el("button", "pmcfg-volta", "↺");
        volta.title = "Voltar ao normal";
        volta.onclick = () => { amb.mudarEtiqueta?.(e.tipo, { off: false, nome: "" }); desenhar(); };
        const l = el("div", "pmcfg-op pmcfg-op-larga", el("div", "pmcfg-info", amostra, el("div", "pmcfg-chave", e.descricao)), el("div", "pmcfg-campo", nome, t, volta));
        l.dataset.busca = `etiqueta ${e.tipo} ${e.padrao} ${e.nome} ${e.descricao}`.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
        return l;
    };

    /** linha de uma seção extra (org, canal, fila vigiada...) */
    const linhaExtra = (x: LinhaExtra) => {
        const campos = x.campos.map(c => {
            if (c.tipo === "info") return el("span", "pmcfg-sub", c.texto);
            if (c.tipo === "emoji") {
                // botão com o emoji atual; clicando abre a grade para escolher
                const mostrar = (v: string) => {
                    const o = c.opcoes.find(x => x.codigo === v);
                    if (!v) return el("span", "pmcfg-emj-txt", "auto");
                    if (v === "-") return el("span", "pmcfg-emj-txt", "nenhum");
                    if (o?.img) { const i = el("img", "pmcfg-emj-img"); i.src = o.img; i.alt = o.nome; return i; }
                    return el("span", "pmcfg-emj-uni", v);
                };
                const bt = el("button", "pmcfg-emj", mostrar(c.valor));
                bt.title = "Escolher emoji";
                const grade = el("div", "pmcfg-emj-grade");
                grade.hidden = true;
                for (const o of [{ codigo: "", nome: "Automático (o plugin escolhe)" }, { codigo: "-", nome: "Nenhum" }, ...c.opcoes]) {
                    const b = el("button", "pmcfg-emj-op" + (o.codigo === c.valor ? " pmcfg-sel" : ""), mostrar(o.codigo));
                    b.title = o.nome;
                    b.onclick = () => { c.mudar(o.codigo); desenhar(); };
                    grade.append(b);
                }
                bt.onclick = () => { grade.hidden = !grade.hidden; };
                const caixa = el("div", "pmcfg-emj-caixa", bt, grade);
                return c.titulo ? el("label", "pmcfg-rot", el("span", "", c.titulo), caixa) : caixa;
            }
            if (c.tipo === "botao") {
                const b = el("button", "pmcfg-bt" + (c.perigo ? " pmcfg-bt-perigo" : ""), c.rotulo);
                b.onclick = () => { c.acao(); desenhar(); };
                return b;
            }
            if (c.tipo === "escolha") {
                const s = el("select", "pmcfg-in");
                for (const [v, t] of c.opcoes) s.append(new Option(t, v));
                s.value = c.valor;
                if (c.titulo) { s.title = c.titulo; s.setAttribute("aria-label", c.titulo); }
                s.onchange = () => { c.mudar(s.value); desenhar(); };
                return c.titulo ? el("label", "pmcfg-rot", el("span", "", c.titulo), s) : s;
            }
            // texto comprido (ex: resposta certa da IA) vira caixa maior
            const i = c.valor.length > 40 ? el("textarea", "pmcfg-in pmcfg-area") : el("input", "pmcfg-in pmcfg-curto");
            i.value = c.valor;
            i.placeholder = c.placeholder ?? "";
            if (c.titulo) { i.title = c.titulo; i.setAttribute("aria-label", c.titulo); }
            i.onchange = () => c.mudar(i.value.trim());
            return c.titulo ? el("label", "pmcfg-rot", el("span", "", c.titulo), i) : i;
        });
        const l = el("div", "pmcfg-op pmcfg-op-larga", el("div", "pmcfg-info", el("div", "pmcfg-nome", x.nome), x.descricao ? el("div", "pmcfg-chave", x.descricao) : null),
            el("div", "pmcfg-campo pmcfg-campo-extra", ...campos));
        l.dataset.busca = `${x.nome} ${x.descricao ?? ""}`.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
        return l;
    };

    function desenhar() {
        const topo = lista.scrollTop;
        const ops = amb.opcoes();
        const cores = ops.filter(o => /^cor/i.test(o.chave)), resto = ops.filter(o => !/^cor/i.test(o.chave));
        const liga = resto.filter(o => o.tipo === "bool"), campos = resto.filter(o => o.tipo !== "bool");
        const etqs = amb.etiquetas?.() ?? [];
        const extras = amb.extras?.() ?? [];
        const secoes: [string, (HTMLElement | null)[]][] = [
            ...extras.map(sx => [sx.titulo, [
                sx.ajuda ? el("div", "pmcfg-ajuda", sx.ajuda) : null,
                ...sx.linhas.length ? sx.linhas.map(linhaExtra) : [el("div", "pmcfg-ajuda", sx.vazio ?? "Nada aqui ainda.")]
            ]] as [string, (HTMLElement | null)[]]),
            ...etqs.length ? [["Etiquetas: esconder e renomear", etqs.map(linhaEtiqueta)] as [string, HTMLElement[]]] : [],
            ["Liga / desliga", liga.map(linha)],
            ["Textos, palavras e números", campos.map(linha)],
            ...cores.length ? [["Cores das etiquetas", cores.map(linha)] as [string, HTMLElement[]]] : []
        ];
        // atalhos para pular direto para cada parte
        nav.replaceChildren(...secoes.map(([t], i) => {
            const b = el("button", "pmcfg-pular", t.replace(/:.*/, ""));
            b.onclick = () => { busca.value = ""; filtrar(); lista.querySelector<HTMLElement>(`[data-secao="${i}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }); };
            return b;
        }));
        lista.replaceChildren(...secoes.flatMap(([t, itens], i) => {
            const h = el("div", "pmcfg-h", t);
            h.dataset.secao = String(i);
            return [h, ...itens.filter((x): x is HTMLElement => !!x)];
        }), el("div", "pmcfg-nada", "Nenhuma opção com esse nome."));
        filtrar();
        lista.scrollTop = topo;
    }
    function filtrar() {
        const q = busca.value.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
        let achou = 0;
        lista.querySelectorAll<HTMLElement>(".pmcfg-op").forEach(l => { const v = !q || l.dataset.busca!.includes(q); l.hidden = !v; if (v) achou++; });
        lista.querySelectorAll<HTMLElement>(".pmcfg-h, .pmcfg-ajuda").forEach(h => { h.hidden = !!q; });
        (lista.querySelector(".pmcfg-nada") as HTMLElement).hidden = achou > 0;
    }
    busca.oninput = filtrar;

    marcar();
    desenhar();
    document.body.append(fundo);
    setTimeout(() => busca.focus(), 0);
    // quem abriu pode pedir para redesenhar (ex: chegou uma lista do servidor)
    return { redesenhar: () => { if (fundo.isConnected) desenhar(); } };
}

/** "a IA entendeu assim: ..." com Sim / Não. Fica por cima de tudo (até do .config) */
export function perguntarEntendeu(texto: string): Promise<boolean> {
    return new Promise(ok => {
        const fundo = el("div", "pmcfg-fundo pmcfg-fundo-alto");
        const sim = el("button", "pmcfg-bt", "✓ Sim, é isso. Ensinar");
        const nao = el("button", "pmcfg-bt pmcfg-bt-perigo", "Não, vou explicar melhor");
        const fim = (v: boolean) => { fundo.remove(); document.removeEventListener("keydown", tecla, true); ok(v); };
        const tecla = (ev: KeyboardEvent) => { if (ev.key === "Escape") { ev.stopPropagation(); fim(false); } };
        document.addEventListener("keydown", tecla, true);
        sim.onclick = () => fim(true);
        nao.onclick = () => fim(false);
        const card = el("div", "pmcfg-card pmcfg-card-peq",
            el("div", "pmcfg-tit", "A IA entendeu assim:"),
            el("div", "pmcfg-entendeu", texto),
            el("div", "pmcfg-sub", "Se estiver certo, confirme. Se não, volte e explique de outro jeito."),
            el("div", "pmcfg-linha pmcfg-fim", nao, sim));
        fundo.append(card);
        document.body.append(fundo);
        setTimeout(() => sim.focus(), 0);
    });
}

export const CONFIG_CSS = `
.pmcfg-fundo { position: fixed; inset: 0; z-index: 10050; background: rgb(0 0 0 / .55); display: flex; align-items: center; justify-content: center; font-family: var(--font-primary, "gg sans", sans-serif); }
.pmcfg-card { --pmcfg-acc: #a78bfa; width: min(640px, calc(100vw - 32px)); max-height: min(86vh, 820px); display: flex; flex-direction: column; gap: 12px;
  background: color-mix(in srgb, var(--pmcfg-acc) 7%, #16141c); color: #f2f0f7; border: 1px solid color-mix(in srgb, var(--pmcfg-acc) 35%, transparent);
  border-radius: 14px; padding: 18px 18px 12px; box-shadow: 0 24px 70px rgb(0 0 0 / .6); }
.pmcfg-topo { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.pmcfg-tit { font-size: 18px; font-weight: 800; color: color-mix(in srgb, var(--pmcfg-acc) 55%, #fff); }
.pmcfg-sub { font-size: 12px; color: #a49eb5; }
.pmcfg-x { background: none; border: 0; color: #a49eb5; font-size: 16px; cursor: pointer; padding: 2px 6px; border-radius: 6px; }
.pmcfg-x:hover { color: #fff; background: #ffffff14; }
.pmcfg-bloco { display: flex; flex-direction: column; gap: 8px; }
.pmcfg-h { font-size: 11px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; color: color-mix(in srgb, var(--pmcfg-acc) 70%, #fff); margin: 10px 0 2px; }
.pmcfg-bloco .pmcfg-h { margin-top: 0; }
.pmcfg-temas { display: flex; flex-wrap: wrap; gap: 6px; }
.pmcfg-tema { display: inline-flex; align-items: center; gap: 6px; background: #ffffff0d; color: #e9e6f2; border: 1px solid #ffffff1a; border-radius: 99px; padding: 4px 10px 4px 5px; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.pmcfg-tema:hover { background: #ffffff18; }
.pmcfg-tema.pmcfg-sel { border-color: var(--pmcfg-acc); box-shadow: 0 0 0 1px var(--pmcfg-acc) inset; }
.pmcfg-bola { width: 16px; height: 16px; border-radius: 50%; box-shadow: 0 0 0 2px #0005 inset; }
.pmcfg-linha { display: flex; align-items: center; gap: 8px; }
.pmcfg-in { background: #0e0d12; color: #f2f0f7; border: 1px solid #ffffff1f; border-radius: 8px; padding: 6px 9px; font: inherit; font-size: 13px; outline: none; min-width: 0; }
.pmcfg-in:focus { border-color: var(--pmcfg-acc); }
.pmcfg-hex { width: 92px; font-family: ui-monospace, Consolas, monospace; }
.pmcfg-busca { width: 100%; box-sizing: border-box; padding: 8px 11px; }
.pmcfg-area { width: 100%; min-height: 54px; resize: vertical; box-sizing: border-box; }
.pmcfg-cor { width: 34px; height: 30px; padding: 0; border: 1px solid #ffffff1f; border-radius: 8px; background: none; cursor: pointer; }
.pmcfg-lista { overflow-y: auto; margin: 0 -6px; padding: 0 6px 4px; display: flex; flex-direction: column; gap: 2px; }
.pmcfg-op { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 7px 8px; border-radius: 8px; }
.pmcfg-op:hover { background: #ffffff08; }
.pmcfg-op-larga { flex-wrap: wrap; }
.pmcfg-op-larga .pmcfg-campo { flex: 1 1 220px; justify-content: flex-end; }
.pmcfg-op-larga .pmcfg-campo > .pmcfg-in { flex: 1; }
.pmcfg-info { min-width: 0; flex: 1 1 260px; }
.pmcfg-nome { font-size: 13.5px; line-height: 1.3; }
.pmcfg-chave { font-size: 11px; color: #7f7891; margin-top: 1px; }
.pmcfg-campo { display: flex; align-items: center; gap: 6px; }
.pmcfg-volta { background: none; border: 0; color: #7f7891; cursor: pointer; font-size: 14px; padding: 2px 4px; border-radius: 6px; }
.pmcfg-volta:hover { color: #fff; background: #ffffff14; }
.pmcfg-chave-liga { flex: none; width: 38px; height: 22px; border-radius: 99px; border: 0; background: #4e4a5a; position: relative; cursor: pointer; transition: background .15s; }
.pmcfg-chave-liga::after { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: left .15s; }
.pmcfg-chave-liga.pmcfg-on { background: var(--pmcfg-acc); }
.pmcfg-chave-liga.pmcfg-on::after { left: 19px; }
.pmcfg-nada { color: #a49eb5; font-size: 13px; padding: 14px 8px; }
.pmcfg-card [hidden] { display: none !important; }
.pmcfg-fundo-alto { z-index: 10080; }
.pmcfg-emj-caixa { position: relative; }
.pmcfg-emj { min-width: 42px; height: 32px; display: inline-flex; align-items: center; justify-content: center; background: #0e0d12; border: 1px solid #ffffff1f; border-radius: 8px; cursor: pointer; color: #f2f0f7; padding: 0 6px; }
.pmcfg-emj:hover { border-color: var(--pmcfg-acc); }
.pmcfg-emj-img { width: 22px; height: 22px; object-fit: contain; }
.pmcfg-emj-uni { font-size: 18px; line-height: 1; }
.pmcfg-emj-txt { font-size: 11px; color: #a49eb5; }
.pmcfg-emj-grade { position: absolute; right: 0; top: 36px; z-index: 5; width: 280px; max-height: 220px; overflow-y: auto; display: flex; flex-wrap: wrap; gap: 3px; padding: 6px;
  background: #16141c; border: 1px solid color-mix(in srgb, var(--pmcfg-acc) 45%, transparent); border-radius: 10px; box-shadow: 0 10px 30px #000a; }
.pmcfg-emj-op { width: 40px; height: 34px; display: inline-flex; align-items: center; justify-content: center; background: none; border: 1px solid transparent; border-radius: 7px; cursor: pointer; color: #f2f0f7; }
.pmcfg-emj-op:hover { background: #ffffff12; }
.pmcfg-emj-op.pmcfg-sel { border-color: var(--pmcfg-acc); }
.pmcfg-card-peq { width: min(480px, calc(100vw - 32px)); }
.pmcfg-entendeu { white-space: pre-wrap; background: #0e0d12; border: 1px solid #ffffff1a; border-radius: 9px; padding: 10px 12px; font-size: 14px; line-height: 1.45; }
.pmcfg-fim { justify-content: flex-end; }
.pmcfg-etq { display: inline-block; font-size: 11px; font-weight: 800; letter-spacing: .02em; padding: 1px 7px; border-radius: 5px; background: color-mix(in srgb, var(--pmcfg-acc) 22%, #2a2633); color: #fff; margin-bottom: 2px; }
.pmcfg-etq-off { opacity: .35; text-decoration: line-through; }
.pmcfg-etq-nome { width: 150px; flex: 0 1 150px !important; }
.pmcfg-in:disabled { opacity: .4; }
.pmcfg-nav { display: flex; flex-wrap: wrap; gap: 4px; margin-top: -4px; }
.pmcfg-pular { background: none; border: 1px solid #ffffff1a; color: #c9c4d6; border-radius: 99px; padding: 2px 9px; font: inherit; font-size: 11.5px; cursor: pointer; }
.pmcfg-pular:hover { border-color: var(--pmcfg-acc); color: #fff; }
.pmcfg-ajuda { font-size: 12px; color: #a49eb5; padding: 0 8px 4px; }
.pmcfg-campo-extra { flex-wrap: wrap; }
.pmcfg-curto { width: 110px; }
.pmcfg-rot { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: #a49eb5; }
.pmcfg-bt { background: color-mix(in srgb, var(--pmcfg-acc) 22%, #2a2633); color: #fff; border: 0; border-radius: 7px; padding: 6px 10px; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.pmcfg-bt:hover { background: color-mix(in srgb, var(--pmcfg-acc) 38%, #2a2633); }
.pmcfg-bt-perigo { background: #3a1f24; color: #ffb4b4; }
.pmcfg-bt-perigo:hover { background: #4d242b; }
.pmcfg-card select.pmcfg-in { padding: 5px 6px; }
`;
