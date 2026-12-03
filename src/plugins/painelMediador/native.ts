/*
 * PainelMediador — conversa com o servidor da carteira (roda no processo principal do Discord).
 * O login fica criptografado pelo Windows, separado por conta do Discord, e nunca volta para a página.
 */

import { DATA_DIR } from "@main/utils/constants";
import { IpcMainInvokeEvent, safeStorage } from "electron";
import { mkdir, readFile, writeFile } from "fs/promises";
import { hostname } from "os";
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
