/*
 * PainelMediador — conversa com o servidor da carteira (roda no processo principal do Discord).
 * O login fica criptografado pelo Windows, separado por conta do Discord, e nunca volta para a página.
 */

import { DATA_DIR } from "@main/utils/constants";
import { ChildProcess, execFile, spawn } from "child_process";
import { randomUUID } from "crypto";
import { BrowserWindow, IpcMainInvokeEvent, safeStorage, screen } from "electron";
import { mkdir, readFile, rename, unlink, writeFile } from "fs/promises";
import { hostname, tmpdir } from "os";
import { join } from "path";

const SERVIDOR = "https://carteiramediador.shardweb.app";
const ARQUIVO = join(DATA_DIR, "carteira-mediador.json");

export interface Resposta { status: number; json: any; }

// conta do Discord -> login criptografado
let logins: Record<string, string> | null = null;
const pedidos: Record<string, string> = {};

const contaValida = (id: unknown): id is string => typeof id === "string" && /^\d{15,25}$/.test(id);

async function lerLogins() {
    if (logins) return logins;
    try { logins = JSON.parse(await readFile(ARQUIVO, "utf-8")); } catch { logins = {}; }
    return logins!;
}

async function gravarLogins() {
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(ARQUIVO, JSON.stringify(logins ?? {}));
}

async function tokenDe(conta: string): Promise<string | null> {
    const guardado = (await lerLogins())[conta];
    if (!guardado) return null;
    try { return safeStorage.decryptString(Buffer.from(guardado, "base64")); } catch { return null; }
}

async function chamar(metodo: string, caminho: string, corpo?: unknown, token?: string | null): Promise<Resposta> {
    try {
        const r = await fetch(SERVIDOR + caminho, {
            method: metodo,
            headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
            body: corpo == null ? undefined : JSON.stringify(corpo),
            // criar um Pix espera a resposta da TurbofyPay
            signal: AbortSignal.timeout(40_000)
        });
        return { status: r.status, json: await r.json().catch(() => null) };
    } catch {
        return { status: 0, json: null };
    }
}

export async function carteiraLigada(_: IpcMainInvokeEvent, conta: string): Promise<boolean> {
    return contaValida(conta) && await conferir(conta) === "ligado";
}

/** pede um código para ligar este computador na carteira dessa conta */
export async function carteiraPedirCodigo(_: IpcMainInvokeEvent, conta: string): Promise<Resposta> {
    if (!contaValida(conta)) return { status: 400, json: null };
    if (!safeStorage.isEncryptionAvailable()) return { status: 400, json: { erro: { mensagem: "O Windows não liberou o cofre para guardar o login" } } };
    const r = await chamar("POST", "/api/vincular", { discordId: conta, dispositivo: hostname() });
    if (r.status !== 200 || !r.json?.pedido) return r;
    pedidos[conta] = r.json.pedido;
    return { status: 200, json: { codigo: r.json.codigo, expira: r.json.expira } };
}

const conferindo: Record<string, Promise<string> | undefined> = {};

/** o código já foi confirmado no Discord? se sim, guarda o login (o servidor só entrega uma vez, então uma consulta por vez) */
function conferir(conta: string): Promise<string> {
    return conferindo[conta] ??= (async () => {
        if (await tokenDe(conta)) return "ligado";
        if (!pedidos[conta]) return "invalido";
        const r = await chamar("GET", `/api/vincular/${encodeURIComponent(pedidos[conta])}`);
        if (r.status !== 200) return "aguardando";
        if (r.json?.status === "ligado" && r.json.token) {
            (await lerLogins())[conta] = safeStorage.encryptString(r.json.token).toString("base64");
            await gravarLogins();
        }
        if (r.json?.status !== "aguardando") delete pedidos[conta];
        return r.json?.status ?? "invalido";
    })().finally(() => { delete conferindo[conta]; });
}

export async function carteiraConferirCodigo(_: IpcMainInvokeEvent, conta: string): Promise<string> {
    return contaValida(conta) ? conferir(conta) : "invalido";
}

/** cola a key direto (sem conectar antes): o servidor cria a carteira e devolve o login, que guardamos aqui.
 *  Devolve a resposta do servidor ({ valida, ate, livre, dias } ou { erro }) para a página mostrar. */
export async function carteiraResgatarKey(_: IpcMainInvokeEvent, conta: string, key: string): Promise<Resposta> {
    if (!contaValida(conta)) return { status: 400, json: { erro: { code: "CONTA", mensagem: "Abra o Discord e tente de novo." } } };
    if (!safeStorage.isEncryptionAvailable()) return { status: 400, json: { erro: { mensagem: "O Windows não liberou o cofre para guardar o login" } } };
    const r = await chamar("POST", "/api/key/resgatar", { key: String(key ?? ""), discordId: conta, dispositivo: hostname() });
    if (r.status === 200 && r.json?.token) {
        (await lerLogins())[conta] = safeStorage.encryptString(r.json.token).toString("base64");
        await gravarLogins();
        const { token, ...resto } = r.json; // o login fica só aqui; não volta para a página
        return { status: 200, json: resto };
    }
    return r;
}

/** chamada comum da carteira; só caminhos /api/ do nosso servidor */
export async function carteiraApi(_: IpcMainInvokeEvent, conta: string, metodo: "GET" | "POST", caminho: string, corpo?: unknown): Promise<Resposta> {
    if (!contaValida(conta) || (metodo !== "GET" && metodo !== "POST") || !/^\/api\/[\w\-/]+(\?[^#\s]*)?$/.test(caminho)) return { status: 400, json: null };
    const token = await tokenDe(conta);
    if (!token) return { status: 401, json: null };
    const r = await chamar(metodo, caminho, corpo, token);
    // login desligado em outro aparelho ou carteira desativada
    if (r.status === 401) {
        delete (await lerLogins())[conta];
        await gravarLogins();
    }
    return r;
}

export async function carteiraSair(_: IpcMainInvokeEvent, conta: string): Promise<void> {
    if (!contaValida(conta)) return;
    const token = await tokenDe(conta);
    if (token) await chamar("POST", "/api/sair", {}, token);
    delete (await lerLogins())[conta];
    await gravarLogins();
}

/* ---------- ler o valor do Pix na imagem do bot (leitor de texto do Windows; não usa internet nem IA) ---------- */
const LEITOR = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$metodo = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*1' } | Select-Object -First 1
function Esperar($op, $tipo) { $t = $metodo.MakeGenericMethod($tipo).Invoke($null, @($op)); $t.Wait(); $t.Result }
$leitor = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$dados = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream((New-Object IO.MemoryStream(, [IO.File]::ReadAllBytes($args[0]))))
$img = Esperar ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($dados)) ([Windows.Graphics.Imaging.BitmapDecoder])
# tamanho normal, pela metade e o dobro: número muito grande só é lido na imagem menor; letra pequena em fundo colorido, na maior
# print do jogo: letra fina e estreita, só é lida com a imagem esticada
$print = $args[1] -eq 'print'
if ($print -and $img.PixelWidth -lt 900) { exit } # pequeno demais: um número errado muda o resultado
foreach ($parte in $(if ($print) { 3 } elseif ($img.PixelWidth -lt 1400) { 1, 2, 0.5 } else { 1, 2 })) {
    $t = New-Object Windows.Graphics.Imaging.BitmapTransform
    $kx = if ($print) { [Math]::Min(2.6, 7000 / $img.PixelWidth) } else { 1 / $parte }
    $ky = if ($print) { $kx / 1.3 } else { $kx }
    $t.ScaledWidth = [uint32]($img.PixelWidth * $kx); $t.ScaledHeight = [uint32]($img.PixelHeight * $ky)
    $t.InterpolationMode = if ($print) { [Windows.Graphics.Imaging.BitmapInterpolationMode]::Cubic } else { [Windows.Graphics.Imaging.BitmapInterpolationMode]::Fant }
    $mapa = Esperar ($img.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied, $t, [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation, [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
    (Esperar ($leitor.RecognizeAsync($mapa)) ([Windows.Media.Ocr.OcrResult])).Lines | ForEach-Object { $c = (@($_.Words | ForEach-Object { $_ })[0]).BoundingRect; "{0}$([char]9){1}$([char]9){2}$([char]9){3}" -f $parte, [int]$c.X, [int]$c.Y, $_.Text }
}
`;
let lendo: Promise<unknown> = Promise.resolve();
let leitorPronto = false;

async function baixarImagem(url: string): Promise<Buffer | null> {
    const r = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: "error" }).catch(() => null);
    if (!r?.ok || !/^image\//.test(r.headers.get("content-type") ?? "")) return null;
    const b = Buffer.from(await r.arrayBuffer());
    return b.length <= 8e6 ? b : null;
}

/** texto da imagem, linha por linha */
export const lerImagem = async (_: IpcMainInvokeEvent, endereco: string): Promise<string> => (await ler(endereco)).map(l => l[3]).join("\n");

/** print do jogo: cada pedaço de texto com a posição */
export const lerLinhas = async (_: IpcMainInvokeEvent, endereco: string) => (await ler(endereco, "print")).map(l => ({ x: Number(l[1]) / 1.3, y: Number(l[2]), t: l[3] }));

/** só imagem guardada no próprio Discord; uma por vez */
async function ler(endereco: string, modo = "pix"): Promise<string[][]> {
    if (process.platform !== "win32") return [];
    let u: URL;
    try { u = new URL(endereco); } catch { return []; }
    if (u.protocol !== "https:" || u.port || !/^(cdn\.discordapp\.com|media\.discordapp\.net|images-ext-\d\.discordapp\.net)$/.test(u.hostname)) return [];
    const agora = async (): Promise<string[][]> => {
        // o Discord converte para PNG, que todo Windows abre
        const png = new URL(u);
        if (png.hostname === "cdn.discordapp.com") png.hostname = "media.discordapp.net";
        png.searchParams.set("format", "png");
        const dados = await baixarImagem(png.href) ?? await baixarImagem(u.href);
        if (!dados) return [];
        const script = join(DATA_DIR, "painel-ler-imagem.ps1"), arq = join(tmpdir(), `painel-${randomUUID()}.png`);
        if (!leitorPronto) { await mkdir(DATA_DIR, { recursive: true }); await writeFile(script, LEITOR); leitorPronto = true; }
        await writeFile(arq, dados);
        try {
            const saida = await new Promise<string>(ok => execFile(join(process.env.SystemRoot ?? "C:\\Windows", "System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
                ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, arq, modo], { windowsHide: true, timeout: 15_000, encoding: "utf8" }, (e, s) => ok(e ? "" : s)));
            return saida.split(/\r?\n/).map(l => l.split("\t")).filter(l => l.length === 4);
        } finally { await unlink(arq).catch(() => { }); }
    };
    const vez = lendo.then(agora, agora);
    lendo = vez.catch(() => { });
    return vez;
}

/* ---------- cada Meet em uma janela do Chrome, dividindo um monitor ---------- */
// argumentos: link, x,y,largura,altura do monitor, janelas das análises abertas (ids), janela desse mesmo Meet (0 = nenhuma),
// janelas de análises que já acabaram (minimiza), pasta do perfil do Chrome (0 = o normal), processo do Discord.
// Depois de dividir, fica vigiando: fechou uma janela, as outras se reorganizam (sai quando sobra uma ou o Discord fecha)
const DIVIDIR = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class Jan {
  delegate bool F(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(F f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  public static List<long> Doc(string processo) {
    var l = new List<long>();
    EnumWindows((h, p) => {
      if (!IsWindowVisible(h) || GetWindowTextLength(h) == 0) return true;
      var c = new StringBuilder(64); GetClassName(h, c, 64); uint id; GetWindowThreadProcessId(h, out id);
      try { if (c.ToString() == "Chrome_WidgetWin_1" && System.Diagnostics.Process.GetProcessById((int)id).ProcessName == processo) l.Add(h.ToInt64()); } catch { }
      return true;
    }, IntPtr.Zero);
    return l;
  }
  public static void Por(long h, int x, int y, int w, int t) { ShowWindow(new IntPtr(h), 9); SetWindowPos(new IntPtr(h), IntPtr.Zero, x, y, w, t, 0x50); }
  public static void Minimizar(long h) { ShowWindow(new IntPtr(h), 6); }
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  public static bool Existe(long h) { return IsWindow(new IntPtr(h)); }
}
'@
try { $null = [Jan]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { }
$x, $y, $larg, $alt = $args[1].Split(',') | ForEach-Object { [int]$_ }
$antes = [Jan]::Doc('chrome')
$minhas = @($args[2].Split(',') | Where-Object { $_ -and $antes.Contains([long]$_) } | ForEach-Object { [long]$_ })
# análise que já acabou: a janela sai da divisão
foreach ($v in $args[4].Split(',')) { if ($v -and $antes.Contains([long]$v)) { [Jan]::Minimizar([long]$v) } }
if ($minhas -notcontains [long]$args[3]) {
    $abrir = @('--new-window', $args[0])
    if ($args[5] -and $args[5] -ne '0') { $abrir = @("--profile-directory=""$($args[5])""") + $abrir }
    Start-Process chrome -ArgumentList $abrir
    for ($i = 0; $i -lt 50; $i++) {
        Start-Sleep -Milliseconds 200
        $nova = [Jan]::Doc('chrome') | Where-Object { -not $antes.Contains($_) } | Select-Object -First 1
        if ($nova) { $minhas += $nova; break }
    }
}
function Arrumar($lista) {
    $n = $lista.Count
    if (-not $n) { return }
    # até 3: lado a lado, todas do mesmo tamanho (em pé). 4 ou mais: grade, todas do mesmo tamanho
    if ($n -le 3) { $cols = $n } else { $cols = [int][Math]::Ceiling([Math]::Sqrt($n)) }
    $linhas = [int][Math]::Ceiling($n / $cols); $w = [int]($larg / $cols); $h = [int]($alt / $linhas)
    # o Chrome volta ao tamanho antigo logo depois de abrir: arruma duas vezes
    foreach ($vez in 1, 2) {
        for ($i = 0; $i -lt $n; $i++) {
            $l = [int][Math]::Floor($i / $cols)
            [Jan]::Por($lista[$i], $x + ($i - $l * $cols) * $w - 7, $y + $l * $h, $w + 14, $h + 7)
        }
        if ($vez -eq 1) { Start-Sleep -Milliseconds 500 }
    }
}
Arrumar $minhas
[Console]::Out.WriteLine(($minhas -join ',')); [Console]::Out.Flush()
# vigia: fechou uma janela do Meet -> as que sobraram dividem o monitor de novo
while ($minhas.Count -gt 1) {
    Start-Sleep -Milliseconds 700
    if (-not (Get-Process -Id ([int]$args[6]) -ErrorAction SilentlyContinue)) { break }
    $vivas = @($minhas | Where-Object { [Jan]::Existe($_) })
    if ($vivas.Count -ne $minhas.Count) {
        $minhas = $vivas
        Arrumar $minhas
        [Console]::Out.WriteLine(($minhas -join ',') + ' '); [Console]::Out.Flush()
    }
}
`;
let abrindo: Promise<unknown> = Promise.resolve();
let abertas: string[] = [];
const doMeet: Record<string, string> = {}; // código do Meet -> janela
let vigia: ChildProcess | null = null;        // o script que reorganiza quando uma janela fecha

/** janelas que ainda existem: o Meet de janela fechada sai da lista */
function janelasAgora(lista: string[]) {
    abertas = lista;
    for (const c of Object.keys(doMeet)) if (!lista.includes(doMeet[c])) delete doMeet[c];
}

/** nome do perfil do Chrome ("Virgilio") -> pasta ("Profile 1"); "" = o perfil normal */
async function pastaDoPerfil(nome: string) {
    nome = (nome ?? "").trim().toLowerCase();
    if (!nome) return "";
    try {
        const estado = JSON.parse(await readFile(join(process.env.LOCALAPPDATA ?? "", "Google", "Chrome", "User Data", "Local State"), "utf-8"));
        const achou = Object.entries<any>(estado?.profile?.info_cache ?? {}).find(([pasta, p]) => String(p?.name ?? "").trim().toLowerCase() === nome || pasta.toLowerCase() === nome);
        return achou?.[0] ?? "";
    } catch { return ""; }
}

/** abre o Meet no Chrome e reparte só as análises abertas no mesmo monitor; false = não deu, abra do jeito normal */
export async function abrirMeet(ev: IpcMainInvokeEvent, link: string, monitor: number, ativos: string[] = [], perfil = ""): Promise<boolean> {
    const codigo = /^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[?#]|$)/.exec(link)?.[1];
    const telas = screen.getAllDisplays().sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
    if (process.platform !== "win32" || !codigo || telas.length < 2) return false;
    const discord = BrowserWindow.fromWebContents(ev.sender), aqui = discord && screen.getDisplayMatching(discord.getBounds()).id;
    // 0 = o primeiro monitor em que o Discord não está
    const tela = telas[monitor - 1] ?? telas.find(t => t.id !== aqui)!, a = screen.dipToScreenRect(null, tela.workArea);
    const agora = async () => {
        // só entram na divisão os Meets das análises que ainda estão abertas
        const vivos = new Set([codigo, ...(Array.isArray(ativos) ? ativos : []).map(l => /[a-z]{3}-[a-z]{4}-[a-z]{3}/.exec(String(l))?.[0]).filter(Boolean)]);
        const velhas: string[] = [];
        for (const c of Object.keys(doMeet)) if (!vivos.has(c)) { velhas.push(doMeet[c]); delete doMeet[c]; }
        abertas = abertas.filter(h => !velhas.includes(h) && Object.values(doMeet).includes(h));
        const pasta = await pastaDoPerfil(perfil);
        const script = join(DATA_DIR, "painel-dividir-meet.ps1");
        await mkdir(DATA_DIR, { recursive: true });
        await writeFile(script, DIVIDIR);
        // o vigia antigo para: o novo script divide e passa a vigiar
        try { vigia?.kill(); } catch { }
        const p = spawn(join(process.env.SystemRoot ?? "C:\\Windows", "System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
            ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, `https://meet.google.com/${codigo}`, [a.x, a.y, a.width, a.height].join(), abertas.join() || "0", doMeet[codigo] ?? "0", velhas.join() || "0", pasta || "0", String(process.pid)],
            { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
        vigia = p;
        const saida = await new Promise<string | null>(ok => {
            let resto = "", primeira = true;
            const prazo = setTimeout(() => { if (primeira) { primeira = false; try { p.kill(); } catch { } ok(null); } }, 25_000);
            p.stdout!.setEncoding("utf8");
            p.stdout!.on("data", (d: string) => {
                resto += d;
                let i: number;
                while ((i = resto.indexOf("\n")) >= 0) {
                    const linha = resto.slice(0, i).trim(); resto = resto.slice(i + 1);
                    if (primeira) { primeira = false; clearTimeout(prazo); ok(linha); }
                    else if (vigia === p) janelasAgora(linha.split(",").filter(Boolean));
                }
            });
            p.on("error", () => { if (primeira) { primeira = false; clearTimeout(prazo); ok(null); } });
            p.on("exit", () => { if (vigia === p) vigia = null; if (primeira) { primeira = false; clearTimeout(prazo); ok(null); } });
        });
        if (saida === null) return false;
        const novas = saida.split(",").filter(Boolean), nova = novas.find(h => !abertas.includes(h));
        if (nova) doMeet[codigo] = nova;
        abertas = novas;
        return novas.length > 0;
    };
    const vez = abrindo.then(agora, agora);
    abrindo = vez.catch(() => { });
    return vez;
}

/* ================= atualizar sozinho =================
 * O Vencord relê o renderer.js do disco a cada Ctrl+R. Então, quando o servidor tem uma
 * versão nova, baixamos os arquivos novos e trocamos no disco. No próximo Ctrl+R já vale.
 * (renderer.js e renderer.css trocam com Ctrl+R; preload/patcher pedem fechar e abrir o Discord.) */
const DIST = __dirname; // onde ficam renderer.js, renderer.css... (o Vencord carrega daqui)
const ARQUIVOS_OK = new Set(["renderer.js", "renderer.css", "preload.js", "patcher.js"]);

async function baixarBinario(caminho: string, token: string): Promise<Buffer | null> {
    try {
        const r = await fetch(SERVIDOR + caminho, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) });
        if (!r.ok) return null;
        return Buffer.from(await r.arrayBuffer());
    } catch { return null; }
}

/** confere se há versão nova; se tiver, baixa e troca os arquivos. Devolve a versão nova ou null. */
export async function verificarAtualizacao(_: IpcMainInvokeEvent, conta: string, versaoAtual: string): Promise<{ novo: string; precisaReiniciar: boolean; } | null> {
    if (!contaValida(conta)) return null;
    const token = await tokenDe(conta);
    if (!token) return null;
    const r = await chamar("GET", "/api/plugin/versao", undefined, token);
    const versao = r.json?.versao;
    if (r.status !== 200 || typeof versao !== "string" || versao === versaoAtual) return null;
    const arquivos: string[] = (Array.isArray(r.json.arquivos) && r.json.arquivos.length ? r.json.arquivos : ["renderer.js", "renderer.css"]).filter((n: string) => ARQUIVOS_OK.has(n));
    // baixa tudo primeiro; só troca se tudo veio certo (não deixa o painel pela metade)
    const baixados: [string, Buffer][] = [];
    for (const nome of arquivos) {
        const dados = await baixarBinario(`/api/plugin/arquivo?nome=${encodeURIComponent(nome)}`, token);
        if (!dados || !dados.length) return null;
        baixados.push([nome, dados]);
    }
    if (!baixados.length) return null;
    try {
        for (const [nome, dados] of baixados) {
            const tmp = join(DIST, nome + ".novo");
            await writeFile(tmp, dados);
            await rename(tmp, join(DIST, nome));
        }
    } catch { return null; }
    return { novo: versao, precisaReiniciar: !!r.json.precisaReiniciar };
}
