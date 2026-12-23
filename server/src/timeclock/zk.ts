// Lecture d'une pointeuse ZKTeco par le réseau (port 4370, TCP ou UDP).
// Fichier autonome, sans dépendance : il est aussi recopié dans le programme du PC (voir program.ts).
// Il ne fait que lire : rien n'est effacé ni modifié dans l'appareil. Ni empreinte ni visage ne sont demandés.
import dgram from 'node:dgram';
import net from 'node:net';

export interface DeviceAddress { host: string; port: number; protocol: 'tcp' | 'udp'; commKey: number }
export interface DeviceContent {
  serial: string | null;
  /** Heure affichée par l'appareil, AAAA-MM-JJTHH:MM:SS. */
  time: string | null;
  users: { pin: string; name: string }[];
  punches: { pin: string; at: string }[];
}

const CMD = {
  attendance: 13, users: 9, option: 11, sizes: 50, connect: 1000, exit: 1001, auth: 1102, time: 201,
  prepare: 1500, data: 1501, free: 1502, prepareBuffer: 1503, readBuffer: 1504,
  ok: 2000, unauthorized: 2005,
};
const TCP_MAGIC = Buffer.from([0x50, 0x50, 0x82, 0x7d]);
const TIMEOUT = 10_000;
/** Aucune pointeuse n'en contient autant : au-delà, la réponse est incohérente. */
const MAX_SIZE = 100_000_000;

interface Packet { command: number; session: number; reply: number; data: Buffer }

function checksum(packet: Buffer): number {
  let sum = 0;
  for (let i = 0; i + 1 < packet.length; i += 2) {
    sum += packet.readUInt16LE(i);
    if (sum > 65535) sum -= 65535;
  }
  if (packet.length % 2) sum += packet[packet.length - 1]!;
  while (sum > 65535) sum -= 65535;
  sum = ~sum;
  while (sum < 0) sum += 65535;
  return sum;
}

/** Réponse à la demande de mot de passe de communication (« Comm Key »). */
export function scrambleKey(key: number, session: number): Buffer {
  let k = 0;
  for (let i = 0; i < 32; i++) k = ((k << 1) | ((key >>> i) & 1)) >>> 0;
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE((k + session) >>> 0);
  const [a, b, c, d] = [bytes[0]! ^ 0x5a, bytes[1]! ^ 0x4b, bytes[2]! ^ 0x53, bytes[3]! ^ 0x4f];
  const ticks = 50;
  return Buffer.from([c ^ ticks, d ^ ticks, ticks, b ^ ticks]);
}

export function decodeTime(value: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  let t = value;
  const next = (size: number) => { const rest = t % size; t = Math.floor(t / size); return rest; };
  const [second, minute, hour, day, month] = [next(60), next(60), next(24), next(31) + 1, next(12) + 1];
  return `${t + 2000}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

const text = (data: Buffer) => {
  const end = data.indexOf(0);
  return data.subarray(0, end < 0 ? data.length : end).toString('utf8').trim();
};

class Connection {
  private session = 0;
  private reply = 65534;
  private received: Packet[] = [];
  private waiting: ((error?: Error) => void) | null = null;
  private failure: Error | null = null;
  private pending: Buffer = Buffer.alloc(0);
  private tcp: net.Socket | null = null;
  private udp: dgram.Socket | null = null;
  private readonly address: DeviceAddress;

  constructor(address: DeviceAddress) { this.address = address; }

  async open(): Promise<void> {
    const { host, port, protocol } = this.address;
    if (protocol === 'udp') {
      const socket = dgram.createSocket('udp4');
      this.udp = socket;
      socket.on('message', (message) => this.push(message));
      socket.on('error', (error) => this.fail(error));
      await new Promise<void>((resolve, reject) => {
        socket.once('error', reject);
        socket.connect(port, host, () => resolve());
      });
      return;
    }
    const socket = net.connect({ host, port });
    this.tcp = socket;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ETIMEDOUT')), TIMEOUT);
      socket.once('connect', () => { clearTimeout(timer); resolve(); });
      socket.once('error', (error) => { clearTimeout(timer); reject(error); });
    });
    socket.on('error', (error) => this.fail(error));
    socket.on('close', () => this.fail(new Error('ECONNRESET')));
    socket.on('data', (chunk: Buffer) => {
      this.pending = Buffer.concat([this.pending, chunk]);
      while (this.pending.length >= 8) {
        const size = this.pending.readUInt32LE(4);
        if (!this.pending.subarray(0, 4).equals(TCP_MAGIC) || size > MAX_SIZE) return this.fail(new Error('EPROTO'));
        if (this.pending.length < 8 + size) return;
        this.push(this.pending.subarray(8, 8 + size));
        this.pending = this.pending.subarray(8 + size);
      }
    });
  }

  private push(packet: Buffer): void {
    if (packet.length < 8) return;
    this.received.push({
      command: packet.readUInt16LE(0), session: packet.readUInt16LE(4), reply: packet.readUInt16LE(6), data: Buffer.from(packet.subarray(8)),
    });
    this.waiting?.();
  }

  private fail(error: Error): void {
    this.failure ??= error;
    this.waiting?.(error);
  }

  private async next(timeout = TIMEOUT): Promise<Packet> {
    if (!this.received.length) {
      if (this.failure) throw this.failure;
      await new Promise<void>((resolve, reject) => {
        const done = (error?: Error) => { clearTimeout(timer); this.waiting = null; if (error) reject(error); else resolve(); };
        const timer = setTimeout(() => done(new Error('ETIMEDOUT')), timeout);
        this.waiting = done;
      });
    }
    return this.received.shift()!;
  }

  private write(command: number, data: Buffer): void {
    const packet = Buffer.alloc(8 + data.length);
    packet.writeUInt16LE(command, 0);
    packet.writeUInt16LE(this.session, 4);
    packet.writeUInt16LE(this.reply, 6);
    data.copy(packet, 8);
    // La somme de contrôle porte sur le numéro précédent : c'est ce que les appareils attendent.
    packet.writeUInt16LE(checksum(packet), 2);
    this.reply = (this.reply + 1) % 65535;
    packet.writeUInt16LE(this.reply, 6);
    if (this.udp) this.udp.send(packet);
    else {
      const top = Buffer.alloc(8);
      TCP_MAGIC.copy(top);
      top.writeUInt32LE(packet.length, 4);
      this.tcp!.write(Buffer.concat([top, packet]));
    }
  }

  async send(command: number, data: Buffer = Buffer.alloc(0)): Promise<Packet> {
    // Un accusé de réception tardif ne doit pas passer pour la réponse suivante.
    this.received = [];
    this.write(command, data);
    const packet = await this.next();
    this.session ||= packet.session;
    return packet;
  }

  async connect(): Promise<void> {
    const hello = await this.send(CMD.connect);
    this.session = hello.session;
    if (hello.command === CMD.ok) return;
    if (hello.command !== CMD.unauthorized) throw new Error('EPROTO');
    const answer = await this.send(CMD.auth, scrambleKey(this.address.commKey, this.session));
    if (answer.command !== CMD.ok) throw new Error('EACCES');
  }

  /** Assemble une réponse envoyée en un ou plusieurs paquets ; rien si la commande est refusée. */
  private async collect(first: Packet): Promise<Buffer | null> {
    if (first.command === CMD.data) return first.data;
    if (first.command !== CMD.prepare || first.data.length < 4) return null;
    const size = first.data.readUInt32LE(0);
    if (size > MAX_SIZE) throw new Error('EPROTO');
    const parts: Buffer[] = [];
    let length = 0;
    while (length < size) {
      const packet = await this.next();
      if (packet.command === CMD.data) { parts.push(packet.data); length += packet.data.length; }
      // Fin annoncée avant d'avoir tout reçu : mieux vaut échouer que d'oublier des pointages.
      else if (packet.command === CMD.ok) break;
      else throw new Error('EPROTO');
    }
    if (length < size) throw new Error('EPROTO');
    // L'accusé final suit la dernière partie ; certains appareils ne l'envoient pas.
    if (!this.received.length) await this.next(1000).catch(() => undefined);
    return Buffer.concat(parts).subarray(0, size);
  }

  /** Lit une table entière (employés ou pointages). */
  async table(command: number, argument = 0): Promise<Buffer> {
    const ask = Buffer.alloc(11);
    ask.writeInt8(1, 0);
    ask.writeInt16LE(command, 1);
    ask.writeInt32LE(argument, 3);
    const answer = await this.send(CMD.prepareBuffer, ask);
    if (answer.command === CMD.data) return answer.data;
    if (answer.command !== CMD.ok || answer.data.length < 5) {
      // Anciens appareils : pas de lecture par morceaux, la table se demande directement.
      const plain = await this.collect(await this.send(command, argument ? Buffer.from([argument]) : undefined));
      if (!plain) throw new Error('EPROTO');
      return plain;
    }
    const size = answer.data.readUInt32LE(1);
    if (size > MAX_SIZE) throw new Error('EPROTO');
    const step = this.udp ? 16 * 1024 : 65_472;
    const parts: Buffer[] = [];
    for (let start = 0; start < size; start += step) {
      const range = Buffer.alloc(8);
      range.writeInt32LE(start, 0);
      range.writeInt32LE(Math.min(step, size - start), 4);
      const part = await this.collect(await this.send(CMD.readBuffer, range));
      if (!part) throw new Error('EPROTO');
      parts.push(part);
    }
    await this.send(CMD.free).catch(() => undefined);
    return Buffer.concat(parts);
  }

  async close(): Promise<void> {
    // Rien à terminer si la connexion n'a jamais abouti : attendre une réponse retarderait l'erreur.
    if (this.session && !this.failure) await this.send(CMD.exit).catch(() => undefined);
    this.tcp?.destroy();
    this.udp?.close();
  }
}

/** Taille d'une ligne, qui dépend du modèle : d'après le nombre annoncé, sinon d'après la longueur totale. */
function rowSize(length: number, count: number, sizes: number[]): number {
  const exact = count > 0 ? length / count : 0;
  return sizes.find((s) => s === exact) ?? sizes.find((s) => length % s === 0) ?? sizes[0]!;
}

function* rows(table: Buffer, count: number, sizes: number[]): Generator<Buffer> {
  if (table.length < 4) return;
  const data = table.subarray(4, 4 + table.readUInt32LE(0));
  const size = rowSize(data.length, count, sizes);
  for (let i = 0; i + size <= data.length; i += size) yield data.subarray(i, i + size);
}

/** Lit l'identité, l'heure, les employés et tous les pointages de l'appareil. */
export async function readDevice(address: DeviceAddress, quick = false): Promise<DeviceContent> {
  const connection = new Connection(address);
  try {
    await connection.open();
    await connection.connect();
    const option = await connection.send(CMD.option, Buffer.from('~SerialNumber\0'));
    const serial = option.command === CMD.ok ? text(option.data).split('=')[1]?.trim() || null : null;
    const clock = await connection.send(CMD.time);
    const time = clock.command === CMD.ok && clock.data.length >= 4 ? decodeTime(clock.data.readUInt32LE(0)) : null;
    if (quick) return { serial, time, users: [], punches: [] };

    const sizes = await connection.send(CMD.sizes);
    const count = (index: number) => (sizes.data.length >= (index + 1) * 4 ? sizes.data.readInt32LE(index * 4) : 0);
    const [userCount, punchCount] = [count(4), count(8)];

    const users: DeviceContent['users'] = [];
    /** Les anciens modèles désignent la personne par son rang et non par son numéro. */
    const byRank = new Map<number, string>();
    for (const row of rows(await connection.table(CMD.users, 5), userCount, [72, 28])) {
      const pin = row.length === 72 ? text(row.subarray(48, 72)) : String(row.readUInt32LE(24));
      const name = text(row.length === 72 ? row.subarray(11, 35) : row.subarray(8, 16));
      byRank.set(row.readUInt16LE(0), pin);
      if (pin) users.push({ pin, name });
    }
    const punches: DeviceContent['punches'] = [];
    const table = sizes.command === CMD.ok && sizes.data.length >= 36 && punchCount === 0 ? Buffer.alloc(0) : await connection.table(CMD.attendance);
    for (const row of rows(table, punchCount, [40, 16, 8])) {
      const [pin, at] = row.length === 40 ? [text(row.subarray(2, 26)), row.readUInt32LE(27)]
        : row.length === 16 ? [String(row.readUInt32LE(0)), row.readUInt32LE(4)]
          : [byRank.get(row.readUInt16LE(0)) ?? String(row.readUInt16LE(0)), row.readUInt32LE(3)];
      if (pin) punches.push({ pin, at: decodeTime(at) });
    }
    return { serial, time, users, punches };
  } finally {
    await connection.close();
  }
}

/** Phrase compréhensible pour une erreur de connexion. */
export function explain(error: unknown): string {
  const { code, message } = error as { code?: string; message?: string };
  const known: Record<string, string> = {
    ETIMEDOUT: 'La pointeuse ne répond pas. Vérifiez son adresse IP et le réseau.',
    ECONNREFUSED: 'La pointeuse refuse la connexion. Vérifiez le port.',
    ECONNRESET: 'La pointeuse a coupé la connexion.',
    EHOSTUNREACH: 'La pointeuse est introuvable sur ce réseau.',
    ENETUNREACH: 'La pointeuse est introuvable sur ce réseau.',
    ENOTFOUND: 'L’adresse de la pointeuse est inconnue.',
    EACCES: 'Mot de passe de communication (Comm Key) refusé par la pointeuse.',
    EPROTO: 'Réponse incompréhensible : essayez l’autre protocole (TCP ou UDP) ou un autre mode de connexion.',
  };
  return known[code ?? ''] ?? known[message ?? ''] ?? 'La lecture de la pointeuse a échoué.';
}
