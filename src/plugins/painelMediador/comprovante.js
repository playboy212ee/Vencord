/*
 * Comprovante da Vegas em imagem. O mesmo desenho é usado no plugin e no site (CarteiraMediador/src/site/comprovante.js).
 */

const dinheiro = c => "R$ " + (c / 100).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
function esconderChave(c) {
    if (c.includes("@")) { const [u, d] = c.split("@"); return `${u.slice(0, 2)}•••@${d}`; }
    return c.length > 8 ? `${c.slice(0, 3)}•••${c.slice(-4)}` : c;
}

/** o que vai escrito, a partir do Pix guardado na carteira */
export function dadosDoComprovante(p) {
    const c = p.comprovante ?? {}, r = c.pixReceipt?.receiver ?? c.detalhes?.recipient ?? c.beneficiario ?? {};
    return {
        valor: dinheiro(p.valor_cents),
        titulo: p.tipo === "REEMBOLSO" ? "Reembolso enviado" : "Pagamento enviado",
        linhas: [
            ["Para", r.name ?? r.nome ?? p.jogador_nome],
            ["CPF/CNPJ", r.documentMasked ?? r.documento],
            ["Banco", r.institution ?? r.banco],
            ["Chave Pix", esconderChave(p.chave)],
            ["Data", new Date(c.liquidado ?? p.finalizado ?? p.criado).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })],
            ["Fila", p.fila_nome?.replace(/^[^\p{L}\p{N}]+/u, "")]
        ].filter(l => l[1]),
        codigo: p.e2e
    };
}

export async function desenharComprovante(p, logo) {
    const d = dadosDoComprovante(p), W = 760, M = 52, linha = 58;
    const H = 452 + d.linhas.length * linha + (d.codigo ? 122 : 24);
    const cv = document.createElement("canvas"), g = cv.getContext("2d");
    cv.width = W * 2; cv.height = H * 2;
    g.scale(2, 2);
    const familia = '"Sora", "gg sans", "Segoe UI", sans-serif';
    await document.fonts?.load(`700 40px ${familia}`).catch(() => { });
    const fonte = (peso, px) => { g.font = `${peso} ${px}px ${familia}`; };
    /** diminui a letra até caber (nunca corta o código do Pix) */
    const escrever = (t, x, y, max, peso, px, min = 12) => { do fonte(peso, px); while (g.measureText(t).width > max && --px >= min); g.fillText(t, x, y, max); };
    const caixa = (x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); };

    // fundo
    const f = g.createLinearGradient(0, 0, W * .6, H);
    f.addColorStop(0, "#3b1385"); f.addColorStop(.42, "#1b0942"); f.addColorStop(1, "#08040f");
    g.fillStyle = f; g.fillRect(0, 0, W, H);
    const luz = g.createRadialGradient(W, 0, 0, W, 0, 520);
    luz.addColorStop(0, "#a646ff70"); luz.addColorStop(1, "#a646ff00");
    g.fillStyle = luz; g.fillRect(0, 0, W, 540);

    // topo
    const img = new Image();
    img.src = logo;
    await img.decode().then(() => { g.save(); caixa(M, 44, 60, 60, 18); g.clip(); g.drawImage(img, M, 44, 60, 60); g.restore(); }, () => { });
    g.textBaseline = "middle";
    g.fillStyle = "#fff"; fonte(700, 28); g.fillText("Vegas", M + 78, 75);
    g.textAlign = "right"; g.fillStyle = "#cdbbef"; fonte(600, 18); g.fillText("Comprovante de Pix", W - M, 75);

    // pago
    g.textAlign = "center";
    g.fillStyle = "#2fd08a24"; g.beginPath(); g.arc(W / 2, 182, 45, 0, 7); g.fill();
    g.fillStyle = "#2fd08a"; g.beginPath(); g.arc(W / 2, 182, 32, 0, 7); g.fill();
    g.strokeStyle = "#08301f"; g.lineWidth = 6; g.lineCap = g.lineJoin = "round";
    g.beginPath(); g.moveTo(W / 2 - 13, 183); g.lineTo(W / 2 - 3, 193); g.lineTo(W / 2 + 14, 173); g.stroke();
    g.fillStyle = "#fff"; escrever(d.valor, W / 2, 284, W - 2 * M, 700, 76);
    g.fillStyle = "#6fe6b4"; fonte(600, 21); g.fillText(d.titulo, W / 2, 344);

    // dados, num papel recortado como bilhete
    const y0 = 388, h = H - y0 - 40;
    g.fillStyle = "#ffffff12"; caixa(M - 20, y0, W - 2 * M + 40, h, 26); g.fill();
    g.strokeStyle = "#ffffff1f"; g.lineWidth = 1; g.stroke();
    d.linhas.forEach(([rotulo, valor], i) => {
        const y = y0 + 12 + linha * (i + .5);
        if (i) { g.fillStyle = "#ffffff17"; g.fillRect(M, y - linha / 2, W - 2 * M, 1); }
        g.textAlign = "left"; g.fillStyle = "#b9a9d8"; fonte(400, 18); g.fillText(rotulo, M, y);
        g.textAlign = "right"; g.fillStyle = "#fff"; escrever(String(valor), W - M, y, W - 2 * M - 150, 600, 20);
    });
    if (d.codigo) {
        const y = y0 + 12 + linha * d.linhas.length;
        g.strokeStyle = "#ffffff45"; g.lineWidth = 2; g.setLineDash([3, 9]); g.beginPath(); g.moveTo(M, y + 4); g.lineTo(W - M, y + 4); g.stroke(); g.setLineDash([]);
        g.textAlign = "left"; g.fillStyle = "#b9a9d8"; fonte(400, 16); g.fillText("Código do Pix, para conferir no app do banco", M, y + 34);
        g.fillStyle = "#fff"; escrever(d.codigo, M, y + 64, W - 2 * M, 600, 22);
    }
    return cv;
}
