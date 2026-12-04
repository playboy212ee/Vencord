/*
 * PainelMediador — conversa com o servidor da carteira (roda no processo principal do Discord).
 * O login fica criptografado pelo Windows, separado por conta do Discord, e nunca volta para a página.
 */

import { DATA_DIR } from "@main/utils/constants";
import { execFile } from "child_process";
import { randomUUID } from "crypto";
import { IpcMainInvokeEvent, safeStorage } from "electron";
import { mkdir, readFile, unlink, writeFile } from "fs/promises";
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
# tamanho normal e pela metade: número muito grande só é lido na imagem menor
# print do jogo: letra fina e estreita, só é lida com a imagem esticada
$print = $args[1] -eq 'print'
if ($print -and $img.PixelWidth -lt 900) { exit } # pequeno demais: um número errado muda o resultado
foreach ($parte in $(if ($print) { 3 } else { 1, 2 })) {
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
