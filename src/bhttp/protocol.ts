// BHTTP/1 in TypeScript: a byte-exact port of the reference server (bserve) and its framing code.
//
// Pure functions, no DOM. Three entry points:
//   encodeRequest  builds the bytes of a request,
//   explain        splits a request stream into the pieces the server reads,
//   serve          answers the stream exactly as bserve would on a fresh connection.
//
// The port follows src/proto.c and src/bserve.c line by line. The file lookup models what the
// C server sees on the machine it was tested on (macOS, case-insensitive APFS, PATH_MAX 1024).

import { SITE_FILES } from "./site.ts";

export { SITE_FILES };

// ----------------------------------------------------------------------------------- types

/** A header field. Names and values are plain text (one character per byte for responses). */
export type Field = { name: string; value: string };

/** A request to encode. `body` makes the request carry DATA frames after its HEADERS frame. */
export type RequestSpec = {
	method: string;
	path: string;
	fields?: Field[];
	body?: Uint8Array | string;
};

/** One piece of the stream: bytes `from` (inclusive) to `to` (exclusive) of the input. */
export type Part = {
	from: number;
	to: number;
	/** Short plain label: "Length", "Type", "Flags", "Request number", "Field", "Value"... */
	name: string;
	/** Short plain sentence fragment: "53 bytes follow", "HEADERS", "path is /index.html". */
	meaning: string;
	/** false when the server never understands these bytes or never reaches them; `meaning` then says why. */
	ok: boolean;
};

/** One response from the server. */
export type Reply = {
	/** The request number the response carries. */
	id: number;
	status: number;
	/** Every header field of the response, in wire order, starting with ":status". */
	fields: Field[];
	body: Uint8Array;
};

export type Outcome = {
	replies: Reply[];
	/** Every byte the server sends back, in order. */
	raw: Uint8Array;
	/** The server closes the connection. */
	closed: boolean;
	/** The server holds an unfinished frame or request and waits for more bytes. */
	waiting: boolean;
	/** One short plain sentence for a visitor. */
	why: string;
};

/** The site root: path (with or without a leading "/") to file contents. */
export type Files = Readonly<Record<string, string | Uint8Array>>;

export type ServeOptions = {
	/** The clock for the `date` header. Default: now. */
	now?: Date;
	/** Absolute path of the site root on the server. Only its name and length matter. Default "/srv/www". */
	root?: string;
	/** The client closes the connection after the last byte (default: it stays open). */
	clientCloses?: boolean;
};

// -------------------------------------------------------------------------------- constants

export const HEADER_LEN = 8;
export const MAX_PAYLOAD = 65535;
export const MAX_FIELDS = 64;
/** PATH_MAX of the machine the server was tested on (macOS). On Linux it is 4096. */
export const PATH_MAX = 1024;
export const DEFAULT_ROOT = "/srv/www";
const CHUNK = 16384;
const T_DATA = 0;
const T_HEADERS = 1;
const F_END = 1;

const STATIC_NAMES: readonly string[] = [
	"",
	":method",
	":path",
	":status",
	"host",
	"user-agent",
	"accept",
	"content-type",
	"content-length",
	"server",
	"date",
];
const STATIC_COUNT = 10;

// ------------------------------------------------------------------------------- utilities

const textEncoder = new TextEncoder();

function latin1(b: Uint8Array, from: number, to: number): string {
	let s = "";
	for (let i = from; i < to; i++) s += String.fromCharCode(b[i] as number);
	return s;
}

function bytesOf(s: string): Uint8Array {
	const out = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
	return out;
}

function hex2(n: number): string {
	return n.toString(16).padStart(2, "0");
}

function concat(chunks: Uint8Array[]): Uint8Array {
	let n = 0;
	for (const c of chunks) n += c.length;
	const out = new Uint8Array(n);
	let o = 0;
	for (const c of chunks) {
		out.set(c, o);
		o += c.length;
	}
	return out;
}

/** Shows bytes for a visitor: printable ASCII as is, anything else as \xNN, long values cut. */
function show(s: string, max = 48): string {
	let out = "";
	let shown = 0;
	for (const ch of s) {
		if (shown === max) {
			out += "...";
			break;
		}
		const c = ch.charCodeAt(0);
		out += c >= 0x20 && c < 0x7f && c !== 0x5c ? ch : `\\x${hex2(c & 0xff)}`;
		shown++;
	}
	return out;
}

function plural(n: number, one: string, many: string): string {
	return `${n} ${n === 1 ? one : many}`;
}

function frameBytes(type: number, flags: number, id: number, payload: Uint8Array): Uint8Array {
	const out = new Uint8Array(HEADER_LEN + payload.length);
	out[0] = payload.length >>> 8;
	out[1] = payload.length & 0xff;
	out[2] = type;
	out[3] = flags;
	out[4] = (id >>> 24) & 0xff;
	out[5] = (id >>> 16) & 0xff;
	out[6] = (id >>> 8) & 0xff;
	out[7] = id & 0xff;
	out.set(payload, HEADER_LEN);
	return out;
}

/** Header-block coding as bh_block_add does: the static index when the name is in the table. */
function encodeBlock(pairs: { name: Uint8Array; value: Uint8Array }[]): Uint8Array {
	const chunks: Uint8Array[] = [];
	for (const { name, value } of pairs) {
		if (name.length === 0 || name.length > 255) throw new RangeError("a field name must be 1 to 255 bytes");
		if (value.length > 0xffff) throw new RangeError("a field value must be at most 65535 bytes");
		const idx = STATIC_NAMES.indexOf(latin1(name, 0, name.length));
		if (idx > 0) chunks.push(Uint8Array.of(idx));
		else chunks.push(Uint8Array.of(0, name.length), name);
		chunks.push(Uint8Array.of(value.length >>> 8, value.length & 0xff), value);
	}
	return concat(chunks);
}

// ----------------------------------------------------------------------------- encodeRequest

/**
 * The bytes of a request: one HEADERS frame (":method" and ":path" first, then `fields`), and, when
 * there is a body, DATA frames after it. Throws a RangeError for input that cannot be encoded.
 */
export function encodeRequest(req: RequestSpec, id = 1): Uint8Array {
	if (!Number.isInteger(id) || id < 0 || id > 0xffffffff) throw new RangeError("request number out of range");
	const pairs = [
		{ name: ":method", value: req.method },
		{ name: ":path", value: req.path },
		...(req.fields ?? []),
	].map((f) => ({ name: textEncoder.encode(f.name), value: textEncoder.encode(f.value) }));
	const block = encodeBlock(pairs);
	if (block.length > MAX_PAYLOAD) throw new RangeError("the header block is longer than 65535 bytes");
	const body = typeof req.body === "string" ? textEncoder.encode(req.body) : (req.body ?? new Uint8Array(0));
	if (body.length === 0) return frameBytes(T_HEADERS, F_END, id, block);
	const chunks = [frameBytes(T_HEADERS, 0, id, block)];
	for (let o = 0; o < body.length; o += MAX_PAYLOAD) {
		const piece = body.subarray(o, Math.min(o + MAX_PAYLOAD, body.length));
		chunks.push(frameBytes(T_DATA, o + MAX_PAYLOAD >= body.length ? F_END : 0, id, piece));
	}
	return concat(chunks);
}

// -------------------------------------------------------------------------- header block parse

type PieceKind = "prefix" | "nlen" | "name" | "vlen" | "value" | "rest";

type Piece = {
	from: number;
	to: number;
	kind: PieceKind;
	ok: boolean;
	/** Why the piece is red, as a sentence fragment. */
	why: string;
	field: number;
};

type BField = {
	name: string;
	index: number;
	prefix: Piece;
	vlen: Piece;
	value: Piece | null;
	from: number;
	to: number;
};

type Block = { pieces: Piece[]; fields: BField[]; broken: string | null };

/** bh_block_parse, but it records every piece and says exactly where and why a block breaks. */
function parseBlock(b: Uint8Array, base: number, len: number): Block {
	const pieces: Piece[] = [];
	const fields: BField[] = [];
	const end = base + len;
	let i = base;

	const add = (from: number, to: number, kind: PieceKind, field: number): Piece => {
		const p: Piece = { from, to, kind, ok: true, why: "", field };
		pieces.push(p);
		return p;
	};
	const stop = (p: Piece, why: string, restFrom: number): Block => {
		p.ok = false;
		p.why = why;
		if (restFrom < end) {
			const r = add(restFrom, end, "rest", -1);
			r.ok = false;
			r.why = "never read: the server gave up at the broken piece before it";
		}
		return { pieces, fields, broken: why };
	};

	while (i < end) {
		if (fields.length === MAX_FIELDS) {
			return stop(add(i, i + 1, "prefix", -1), "more than 64 fields: the server gives up at this one", i + 1);
		}
		const no = fields.length;
		const pre = b[i] as number;
		const prefix = add(i, i + 1, "prefix", no);
		i++;
		let name: string;
		let index = 0;
		let last = prefix;
		if (pre === 0) {
			if (i >= end) return stop(prefix, "a literal name needs a length byte, but the block ends here", i);
			const nl = b[i] as number;
			const np = add(i, i + 1, "nlen", no);
			i++;
			if (nl === 0) return stop(np, "a name length of 0 is not allowed", i);
			if (nl > end - i) {
				return stop(np, `the name should be ${nl} bytes but only ${end - i} are left in the block`, i);
			}
			const nm = add(i, i + nl, "name", no);
			for (let k = 0; k < nl; k++) {
				const c = b[i + k] as number;
				let bad = "";
				if (c === 0x20) bad = "a space";
				else if (c < 0x20) bad = `the control byte 0x${hex2(c)}`;
				else if (c >= 0x7f) bad = `the byte 0x${hex2(c)}`;
				else if (c >= 0x41 && c <= 0x5a) bad = `the capital letter ${String.fromCharCode(c)}`;
				if (bad) return stop(nm, `names must be lower-case printable ASCII, and this one has ${bad}`, i + nl);
			}
			name = latin1(b, i, i + nl);
			i += nl;
			last = nm;
		} else if (pre <= STATIC_COUNT) {
			name = STATIC_NAMES[pre] as string;
			index = pre;
		} else {
			return stop(prefix, `0x${hex2(pre)} is not a name code the server knows (only 1 to 10)`, i);
		}
		if (end - i < 2) {
			if (end - i === 0) return stop(last, "the block ends here, so the value length is missing", i);
			const vp = add(i, end, "vlen", no);
			i = end;
			return stop(vp, "the value length needs 2 bytes but only 1 is left", end);
		}
		const vl = ((b[i] as number) << 8) | (b[i + 1] as number);
		const vp = add(i, i + 2, "vlen", no);
		i += 2;
		if (vl > end - i)
			return stop(vp, `the value should be ${vl} bytes but only ${end - i} are left in the block`, i);
		const value = vl > 0 ? add(i, i + vl, "value", no) : null;
		fields.push({ name, index, prefix, vlen: vp, value, from: i, to: i + vl });
		i += vl;
	}
	return { pieces, fields, broken: null };
}

// --------------------------------------------------------------------------- request analysis

type Analysis = {
	/** 0 = valid so far, else the error status (bserve's request.status). */
	status: number;
	head: boolean;
	/** The decoded path with query and fragment stripped, one character per byte. */
	path: string;
	/** Sentence for a visitor when status is not 0. */
	sentence: string;
	/** Set when the HEADERS frame as a whole is at fault (a missing field has no bytes to mark). */
	typeWhy: string;
};

function unhex(c: number): number {
	if (c >= 0x30 && c <= 0x39) return c - 0x30;
	if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
	if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
	return -1;
}

/** decode_path: strips ?query and #fragment, percent-decodes. Fails like the C code. */
function decodePath(b: Uint8Array, from: number, to: number): { path: string; fail: string } {
	let out = "";
	for (let i = from; i < to && b[i] !== 0x3f && b[i] !== 0x23; i++) {
		let c = b[i] as number;
		if (c === 0x25) {
			const hi = i + 2 < to ? unhex(b[i + 1] as number) : -1;
			const lo = i + 2 < to ? unhex(b[i + 2] as number) : -1;
			if (hi < 0 || lo < 0) return { path: "", fail: "a bad % escape (it needs two hex digits)" };
			c = (hi << 4) | lo;
			i += 2;
		}
		if (c === 0) return { path: "", fail: "a zero byte" };
		if (out.length + 1 >= PATH_MAX) return { path: "", fail: `more than ${PATH_MAX - 1} bytes` };
		out += String.fromCharCode(c);
	}
	return { path: out, fail: "" };
}

function flag(p: Piece, why: string): void {
	p.ok = false;
	p.why = why;
}

/** parse_request from bserve.c. Marks the offending pieces of `block` on the way. */
function analyzeRequest(b: Uint8Array, id: number, block: Block): Analysis {
	const res = (status: number, sentence: string, typeWhy = ""): Analysis => ({
		status,
		head: false,
		path: "",
		sentence,
		typeWhy,
	});
	if (block.broken) {
		return res(400, `The header block is broken (${block.broken}), so the server answers 400.`);
	}
	if (id === 0) return res(400, "Request number 0 is not allowed, so the server answers 400.");

	let method: BField | null = null;
	let path: BField | null = null;
	for (const f of block.fields) {
		const isMethod = f.name === ":method";
		const isPath = f.name === ":path";
		if (!isMethod && !isPath) continue;
		if (isMethod ? method : path) {
			flag(f.prefix, `${f.name} appears a second time, and a request may have only one`);
			return res(400, `The request has ${f.name} twice, so the server answers 400.`);
		}
		if (isMethod) method = f;
		else path = f;
	}
	if (!method) {
		return res(
			400,
			"The request has no :method field, so the server answers 400.",
			"this HEADERS frame has no :method field",
		);
	}
	if (!path) {
		return res(
			400,
			"The request has no :path field, so the server answers 400.",
			"this HEADERS frame has no :path field",
		);
	}
	if (path.to === path.from) {
		flag(path.vlen, "the path is empty, but it must start with /");
		return res(400, "The path is empty, so the server answers 400.");
	}
	if (b[path.from] !== 0x2f) {
		if (path.value) flag(path.value, "the path must start with /");
		return res(400, "The path does not start with /, so the server answers 400.");
	}
	const dec = decodePath(b, path.from, path.to);
	if (dec.fail) {
		if (path.value) flag(path.value, `the path has ${dec.fail}`);
		return res(400, `The path has ${dec.fail}, so the server answers 400.`);
	}
	const m = latin1(b, method.from, method.to);
	const out: Analysis = { status: 0, head: false, path: dec.path, sentence: "", typeWhy: "" };
	if (m === "HEAD") out.head = true;
	else if (m !== "GET") {
		if (method.value) flag(method.value, "only GET and HEAD are served here");
		out.status = 405;
		out.sentence = `The method ${show(m, 16)} is not supported (only GET and HEAD), so the server answers 405.`;
	}
	return out;
}

// ----------------------------------------------------------------------------- the site files

type FNode =
	| { dir: true; kids: Map<string, { name: string; node: FNode }> }
	| { dir: false; name: string; data: Uint8Array };

function lowerOfUpper(s: string): string {
	return s.toUpperCase().toLowerCase();
}

/** Case folding of APFS (case-insensitive, full Unicode folding): "\u00df" matches "ss", "\u017f" matches "s". */
function fold(s: string): string {
	let out = "";
	for (const ch of s) out += ch === "\u0131" ? ch : lowerOfUpper(lowerOfUpper(ch));
	return out;
}

function newDir(): FNode & { dir: true } {
	return { dir: true, kids: new Map() };
}

type Site = { chain: FNode[]; names: string[]; rootDepth: number; rootStr: string };

function buildSite(files: Files, root: string): Site {
	const top = newDir();
	const chain: FNode[] = [top];
	const names: string[] = [""];
	let cur = top;
	const rootParts = root.split("/").filter((s) => s !== "");
	for (const part of rootParts) {
		const d = newDir();
		cur.kids.set(fold(part), { name: part, node: d });
		chain.push(d);
		names.push(part);
		cur = d;
	}
	for (const [key, content] of Object.entries(files)) {
		const parts = key.split("/").filter((s) => s !== "");
		const fileName = parts.pop();
		if (fileName === undefined) continue;
		let dir = cur;
		for (const p of parts) {
			const existing = dir.kids.get(fold(p));
			if (existing?.node.dir) dir = existing.node;
			else {
				const d = newDir();
				dir.kids.set(fold(p), { name: p, node: d });
				dir = d;
			}
		}
		const data = typeof content === "string" ? bytesOf(content) : content;
		dir.kids.set(fold(fileName), { name: fileName, node: { dir: false, name: fileName, data } });
	}
	return {
		chain,
		names,
		rootDepth: chain.length,
		rootStr: rootParts.length ? `/${rootParts.join("/")}` : "",
	};
}

type Found = { ok: true; data: Uint8Array; name: string } | { ok: false; outside: boolean };

function utf8Key(s: string): string | null {
	try {
		return fold(new TextDecoder("utf-8", { fatal: true }).decode(bytesOf(s)));
	} catch {
		return null;
	}
}

/** open_under_root: realpath as macOS does it (dots are handled by name only), then the root check. */
function findFile(site: Site, path: string): Found {
	const tail = path.endsWith("/") ? "index.html" : "";
	if (site.rootStr.length + path.length + tail.length > PATH_MAX) return { ok: false, outside: false };
	const stack = site.chain.slice();
	for (const comp of (path + tail).split("/")) {
		if (comp === "" || comp === ".") continue;
		if (comp === "..") {
			if (stack.length > 1) stack.pop();
			continue;
		}
		const top = stack[stack.length - 1] as FNode;
		if (!top.dir) return { ok: false, outside: false };
		const key = utf8Key(comp);
		const kid = key === null ? undefined : top.kids.get(key);
		if (!kid) return { ok: false, outside: false };
		stack.push(kid.node);
	}
	if (stack.length < site.rootDepth) return { ok: false, outside: true };
	let node = stack[stack.length - 1] as FNode;
	if (node.dir) {
		const idx = node.kids.get("index.html");
		if (!idx) return { ok: false, outside: false };
		node = idx.node;
	}
	if (node.dir) return { ok: false, outside: false };
	return { ok: true, data: node.data, name: node.name };
}

const CONTENT_TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".htm": "text/html; charset=utf-8",
	".txt": "text/plain; charset=utf-8",
	".css": "text/css",
	".js": "text/javascript",
	".json": "application/json",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".svg": "image/svg+xml",
	".ico": "image/x-icon",
	".pdf": "application/pdf",
};

function contentType(fileName: string): string {
	const dot = fileName.lastIndexOf(".");
	if (dot < 0) return "application/octet-stream";
	return CONTENT_TYPES[fileName.slice(dot).toLowerCase()] ?? "application/octet-stream";
}

// ------------------------------------------------------------------------------ the server

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function httpDate(d: Date): string {
	const p2 = (n: number) => String(n).padStart(2, "0");
	return `${DAYS[d.getUTCDay()]}, ${p2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} GMT`;
}

function reasonOf(status: number): string {
	switch (status) {
		case 200:
			return "OK";
		case 400:
			return "Bad Request";
		case 404:
			return "Not Found";
		case 405:
			return "Method Not Allowed";
		default:
			return "Internal Server Error";
	}
}

type Role =
	| "cut-header"
	| "cut-payload"
	| "unknown"
	| "headers"
	| "headers-busy"
	| "data-open"
	| "data-stray"
	| "data-other";

type FrameRec = {
	at: number;
	/** Header bytes present (8 when complete). */
	have: number;
	len: number;
	type: number;
	flags: number;
	id: number;
	role: Role;
	/** Payload bytes present. */
	got: number;
	block: Block | null;
	analysis: Analysis | null;
};

type Run = {
	frames: FrameRec[];
	replies: Reply[];
	raw: Uint8Array;
	/** One sentence per frame that made the server do something visible. */
	events: string[];
	/** How many frames of unknown type were skipped. */
	skips: number;
	tail: "none" | "empty" | "cut-header" | "cut-payload" | "open-request";
	tailFrame: FrameRec | null;
};

function run(bytes: Uint8Array, files: Files, now: Date, root: string): Run {
	const site = buildSite(files, root);
	const out: Uint8Array[] = [];
	const replies: Reply[] = [];
	const events: string[] = [];
	let skips = 0;
	const frames: FrameRec[] = [];
	const date = httpDate(now);
	const enc = (s: string) => bytesOf(s);

	const sendHead = (id: number, status: number, ctype: string, length: number, end: boolean): Reply => {
		const fields: Field[] = [
			{ name: ":status", value: String(status) },
			{ name: "server", value: "bserve/1" },
			{ name: "date", value: date },
			{ name: "content-type", value: ctype },
			{ name: "content-length", value: String(length) },
		];
		const block = encodeBlock(fields.map((f) => ({ name: enc(f.name), value: enc(f.value) })));
		out.push(frameBytes(T_HEADERS, end ? F_END : 0, id, block));
		const r: Reply = { id, status, fields, body: new Uint8Array(0) };
		replies.push(r);
		return r;
	};
	const sendError = (id: number, status: number, head: boolean): void => {
		const body = enc(`${status} ${reasonOf(status)}\n`);
		const r = sendHead(id, status, "text/plain; charset=utf-8", body.length, head);
		if (!head) {
			out.push(frameBytes(T_DATA, F_END, id, body));
			r.body = body;
		}
	};
	const respond = (id: number, a: Analysis): void => {
		if (a.status) {
			events.push(a.sentence);
			sendError(id, a.status, false);
			return;
		}
		const found = findFile(site, a.path);
		if (!found.ok) {
			events.push(
				found.outside
					? `The path ${show(a.path)} leads outside the site folder, so the server answers 404.`
					: `There is no file for ${show(a.path)}, so the server answers 404.`,
			);
			sendError(id, 404, a.head);
			return;
		}
		const size = found.data.length;
		const empty = a.head || size === 0;
		events.push(
			`The server found ${show(a.path)} and sent it back with status 200${a.head ? " (headers only, because the method is HEAD)" : ""}.`,
		);
		const r = sendHead(id, 200, contentType(found.name), size, empty);
		if (!empty) {
			const parts: Uint8Array[] = [];
			let left = size;
			let off = 0;
			for (;;) {
				const n = Math.min(left, CHUNK);
				left -= n;
				out.push(frameBytes(T_DATA, left <= 0 ? F_END : 0, id, found.data.subarray(off, off + n)));
				parts.push(found.data.subarray(off, off + n));
				off += n;
				if (left <= 0) break;
			}
			r.body = concat(parts);
		}
	};

	let pending: { id: number; analysis: Analysis } | null = null;
	let pos = 0;
	let tail: Run["tail"] = "none";
	let tailFrame: FrameRec | null = null;
	if (bytes.length === 0) tail = "empty";

	while (pos < bytes.length) {
		const remaining = bytes.length - pos;
		if (remaining < HEADER_LEN) {
			tailFrame = {
				at: pos,
				have: remaining,
				len: 0,
				type: 0,
				flags: 0,
				id: 0,
				role: "cut-header",
				got: 0,
				block: null,
				analysis: null,
			};
			frames.push(tailFrame);
			tail = "cut-header";
			break;
		}
		const len = ((bytes[pos] as number) << 8) | (bytes[pos + 1] as number);
		const type = bytes[pos + 2] as number;
		const flags = bytes[pos + 3] as number;
		const id =
			(((bytes[pos + 4] as number) << 24) |
				((bytes[pos + 5] as number) << 16) |
				((bytes[pos + 6] as number) << 8) |
				(bytes[pos + 7] as number)) >>>
			0;
		const rec: FrameRec = {
			at: pos,
			have: HEADER_LEN,
			len,
			type,
			flags,
			id,
			role: "unknown",
			got: len,
			block: null,
			analysis: null,
		};
		frames.push(rec);
		if (remaining < HEADER_LEN + len) {
			rec.role = "cut-payload";
			rec.got = remaining - HEADER_LEN;
			tail = "cut-payload";
			tailFrame = rec;
			break;
		}
		const payloadAt = pos + HEADER_LEN;
		if (type === T_HEADERS) {
			if (pending) {
				rec.role = "headers-busy";
				events.push(
					"A new request began while the last request's body was still open, so the server answers 400.",
				);
				sendError(id, 400, false);
			} else {
				rec.role = "headers";
				rec.block = parseBlock(bytes, payloadAt, len);
				rec.analysis = analyzeRequest(bytes, id, rec.block);
				if (flags & F_END) respond(id, rec.analysis);
				else pending = { id, analysis: rec.analysis };
			}
		} else if (type === T_DATA) {
			if (pending && id === pending.id) {
				rec.role = "data-open";
				if (flags & F_END) {
					const p = pending;
					pending = null;
					respond(id, p.analysis);
				}
			} else {
				rec.role = pending ? "data-other" : "data-stray";
				events.push(
					pending
						? `A DATA frame carried request number ${id}, but the open request is number ${pending.id}, so the server answers 400.`
						: "A DATA frame arrived with no request open, so the server answers 400.",
				);
				sendError(id, 400, false);
			}
		} else {
			rec.role = "unknown";
			skips++;
			events.push(
				`The server skipped a frame of unknown type 0x${hex2(type)} and sent nothing back, as the spec requires.`,
			);
		}
		pos += HEADER_LEN + len;
	}
	if (tail === "none" && pending) {
		tail = "open-request";
		tailFrame = frames[frames.length - 1] ?? null;
	}
	return { frames, replies, raw: concat(out), events, skips, tail, tailFrame };
}

function whySentence(r: Run, clientCloses: boolean): string {
	let head: string;
	if (r.events.length === 0) head = "";
	else if (r.events.length === 1) head = r.events[0] as string;
	else {
		const did: string[] = [];
		if (r.skips > 0) did.push(`skipped ${plural(r.skips, "frame", "frames")} of unknown type`);
		did.push(
			r.replies.length === 0
				? "sent no answer"
				: `sent ${plural(r.replies.length, "answer", "answers")} (${r.replies.map((x) => x.status).join(", ")})`,
		);
		head = `In order, the server ${did.join(" and ")}.`;
	}
	const f = r.tailFrame;
	let tail = "";
	if (clientCloses) {
		if (r.tail === "cut-header" || r.tail === "cut-payload") {
			tail = "The connection ended in the middle of a frame, so the server closed it and dropped that frame.";
		} else if (r.tail === "open-request") {
			tail =
				"The connection ended before the request body was finished, so the server closed it without answering.";
		} else tail = "The connection ended, so the server closed it.";
		if (r.tail === "empty") return "Nothing was sent and the connection ended, so the server closed it.";
		return head ? `${head} ${tail}` : tail;
	}
	if (r.tail === "empty") return "No bytes have arrived, so the server waits for a request.";
	if (r.tail === "cut-header" && f) {
		tail = `The last frame header is cut off after ${f.have} of 8 bytes, so the server waits for the rest.`;
	} else if (r.tail === "cut-payload" && f) {
		tail = `The last frame says ${f.len} bytes follow but only ${f.got} arrived, so the server waits for the other ${f.len - f.got}.`;
	} else if (r.tail === "open-request") {
		tail = "The request has no END flag yet, so the server waits for its body.";
	}
	if (!head && !tail) return "The server has nothing more to do and waits for the next request.";
	return head ? (tail ? `${head} ${tail}` : head) : tail;
}

/**
 * What bserve sends back on a fresh connection that receives exactly `bytes` and then stays open
 * (or, with `clientCloses`, is closed by the client right after them).
 */
export function serve(bytes: Uint8Array, files: Files = SITE_FILES, options: ServeOptions = {}): Outcome {
	const r = run(bytes, files, options.now ?? new Date(), options.root ?? DEFAULT_ROOT);
	const clientCloses = options.clientCloses === true;
	return {
		replies: r.replies,
		raw: r.raw,
		closed: clientCloses,
		waiting: !clientCloses && r.tail !== "none",
		why: whySentence(r, clientCloses),
	};
}

// ------------------------------------------------------------------------------ explain

function lengthMeaning(n: number): string {
	return n === 0 ? "nothing follows" : n === 1 ? "1 byte follows" : `${n} bytes follow`;
}

function flagsMeaning(type: number, flags: number): { text: string; ok: boolean } {
	const end = (flags & F_END) !== 0;
	const extra = flags & 0xfe;
	let text: string;
	if (type === T_HEADERS) text = end ? "END: no body follows" : "no END: a body follows in DATA frames";
	else text = end ? "END: this is the last piece of the body" : "no END: more body follows";
	if (extra) text += `; the bits 0x${hex2(extra)} mean nothing in version 1, so the server ignores them`;
	return { text, ok: extra === 0 };
}

const FIELD_VALUE_LABEL: Record<string, string> = {
	":method": "method",
	":path": "path",
	":status": "status",
	host: "host",
	"user-agent": "user agent",
	accept: "accepts",
	"content-type": "content type",
	"content-length": "content length",
	server: "server",
	date: "date",
};

function pieceMeaning(p: Piece, f: BField | undefined, b: Uint8Array): string {
	const text = latin1(b, p.from, p.to);
	switch (p.kind) {
		case "prefix":
			return !f
				? "the start of a field"
				: f.index > 0
					? `name code ${f.index} stands for ${f.name}`
					: "code 0: the name follows as text";
		case "nlen":
			return `the name is ${b[p.from] as number} bytes long`;
		case "name":
			return `name is ${show(text)}`;
		case "vlen": {
			const n = ((b[p.from] as number) << 8) | (b[p.from + 1] as number);
			return n === 0 ? "the value is empty" : `the value is ${plural(n, "byte", "bytes")} long`;
		}
		case "value": {
			if (!f) return `value is ${show(text)}`;
			const label = FIELD_VALUE_LABEL[f.name];
			if (label)
				return `${label} is ${show(text)}${f.name === ":method" || f.name === ":path" ? "" : " (the server does not use it)"}`;
			return `${f.name} is ${show(text)} (the server ignores this field)`;
		}
		default:
			return "";
	}
}

const PIECE_NAME: Record<PieceKind, string> = {
	prefix: "Field",
	nlen: "Name length",
	name: "Name",
	vlen: "Value length",
	value: "Value",
	rest: "Rest of block",
};

/**
 * Splits a request stream into the pieces bserve reads: for every frame its length, type, flags and
 * request number, then its payload (for HEADERS: every field). The parts cover every byte exactly once,
 * in order. Never throws.
 */
export function explain(bytes: Uint8Array): Part[] {
	const r = run(bytes, SITE_FILES, new Date(0), DEFAULT_ROOT);
	const parts: Part[] = [];
	const add = (from: number, to: number, name: string, meaning: string, ok: boolean) => {
		if (to > from) parts.push({ from, to, name, meaning, ok });
	};

	for (const rec of r.frames) {
		const at = rec.at;
		if (rec.role === "cut-header") {
			const k = rec.have;
			const regions: [number, number, string][] = [
				[0, 2, "Length"],
				[2, 3, "Type"],
				[3, 4, "Flags"],
				[4, 8, "Request number"],
			];
			for (const [a, z, name] of regions) {
				if (a < k) {
					add(
						at + a,
						at + Math.min(z, k),
						name,
						`the frame header needs 8 bytes and only ${k} arrived, so the server waits for ${8 - k} more`,
						false,
					);
				}
			}
			continue;
		}

		const fl = flagsMeaning(rec.type, rec.flags);
		add(at, at + 2, "Length", lengthMeaning(rec.len), true);

		// Type
		let typeMeaning: string;
		let typeOk = true;
		if (rec.role === "unknown") {
			typeMeaning = `type 0x${hex2(rec.type)} is unknown, so the server skips the whole frame`;
			typeOk = false;
		} else if (rec.role === "headers-busy") {
			typeMeaning = "HEADERS, but the last request is still open, so the server answers 400";
			typeOk = false;
		} else if (rec.role === "data-stray") {
			typeMeaning = "DATA, but no request is open, so the server answers 400";
			typeOk = false;
		} else if (rec.type === T_HEADERS) {
			typeMeaning = "HEADERS";
			if (rec.analysis?.typeWhy) {
				typeMeaning = `HEADERS, but ${rec.analysis.typeWhy}, so the server answers 400`;
				typeOk = false;
			}
		} else typeMeaning = "DATA";
		add(at + 2, at + 3, "Type", typeMeaning, typeOk);

		// Flags
		if (rec.role === "unknown")
			add(at + 3, at + 4, "Flags", "not looked at, because the frame is skipped", false);
		else if (rec.role === "headers-busy" || rec.role === "data-stray" || rec.role === "data-other") {
			add(at + 3, at + 4, "Flags", "not looked at, because the server refuses this frame", false);
		} else add(at + 3, at + 4, "Flags", fl.text, fl.ok);

		// Request number
		let idMeaning: string;
		let idOk = true;
		if (rec.role === "unknown") {
			idMeaning = "not looked at, because the frame is skipped";
			idOk = false;
		} else if (rec.role === "headers" && rec.id === 0) {
			idMeaning = "0 is not allowed for a request, so the server answers 400";
			idOk = false;
		} else if (rec.role === "data-other") {
			idMeaning = `request ${rec.id}, but the open request has another number, so the server answers 400`;
			idOk = false;
		} else if (rec.role === "data-open") idMeaning = `part of request ${rec.id}`;
		else idMeaning = `request ${rec.id}`;
		add(at + 4, at + 8, "Request number", idMeaning, idOk);

		// Payload
		const pFrom = at + HEADER_LEN;
		if (rec.role === "cut-payload") {
			add(
				pFrom,
				pFrom + rec.got,
				"Payload",
				`cut off: ${rec.got} of ${rec.len} bytes arrived, so the server keeps waiting for the other ${rec.len - rec.got}`,
				false,
			);
		} else if (rec.role === "unknown") {
			add(
				pFrom,
				pFrom + rec.len,
				"Skipped bytes",
				`${plural(rec.len, "byte", "bytes")} the server reads and throws away`,
				false,
			);
		} else if (rec.role === "data-open") {
			add(
				pFrom,
				pFrom + rec.len,
				"Body",
				`${plural(rec.len, "byte", "bytes")} of body (the server reads and discards them)`,
				true,
			);
		} else if (rec.role === "data-stray" || rec.role === "data-other") {
			add(pFrom, pFrom + rec.len, "Body", "not used, because the frame is refused", false);
		} else if (rec.role === "headers-busy") {
			add(pFrom, pFrom + rec.len, "Header block", "not read, because the frame is refused", false);
		} else if (rec.role === "headers" && rec.block) {
			const byField = rec.block.fields;
			for (const p of rec.block.pieces) {
				const f = p.field >= 0 ? byField[p.field] : undefined;
				const base = p.ok ? pieceMeaning(p, f, bytes) : p.why;
				add(p.from, p.to, PIECE_NAME[p.kind], base, p.ok);
			}
		}
	}
	return parts;
}
