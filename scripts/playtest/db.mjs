// A real Postgres that lives in memory, behind the few Supabase addresses the
// game uses (/auth, /rest, /realtime). Tables, access rules and triggers are
// built from live-schema.json, so a query the real database would refuse is
// refused here too. It holds no real data and is gone when the run ends.
import { createServer } from "node:http";
import { createHmac, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { WebSocketServer } from "ws";

const JWT_SECRET = "local-playtest-only";
const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
function sign(claims) {
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ exp: Math.floor(Date.now() / 1000) + 7200, ...claims })}`;
  return `${body}.${createHmac("sha256", JWT_SECRET).update(body).digest("base64url")}`;
}
function claimsOf(token) {
  const [h, p, s] = (token ?? "").split(".");
  if (!s || createHmac("sha256", JWT_SECRET).update(`${h}.${p}`).digest("base64url") !== s) return null;
  return JSON.parse(Buffer.from(p, "base64url").toString());
}
export const ANON_KEY = sign({ role: "anon", iss: "playtest", exp: 2208988800 });
export const SERVICE_KEY = sign({ role: "service_role", iss: "playtest", exp: 2208988800 });

const q = (name) => `"${String(name).replace(/"/g, '""')}"`;

// ─── Tables ─────────────────────────────────────────────────────────────────
const RIGHTS = { a: "insert", r: "select", w: "update", d: "delete" };
function grants(acl, on, col) {
  return (acl ?? "").replace(/^\{|\}$/g, "").split(",").flatMap((one) => {
    const [who, rest = ""] = one.split("=");
    if (!["anon", "authenticated", "service_role", ""].includes(who)) return [];
    const letters = rest.split("/")[0];
    return [...letters].flatMap((l) => RIGHTS[l] ? [`grant ${RIGHTS[l]}${col ? `(${q(col)})` : ""} on ${on} to ${who || "public"};`] : []);
  });
}

function buildSql(s) {
  const out = [`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text unique, raw_user_meta_data jsonb default '{}', created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $$;
    create function public.uuid_generate_v4() returns uuid language sql volatile as $$ select gen_random_uuid() $$;
    grant execute on all functions in schema auth, public to anon, authenticated, service_role;
    set check_function_bodies = off;`];
  for (const t of s.tables) {
    out.push(`create table public.${q(t.t)} (${t.cols.map((c) => `${q(c.n)} ${c.ty}${c.d ? ` default ${c.d}` : ""}${c.nn ? " not null" : ""}`).join(", ")});`);
  }
  for (const kind of ["p", "u", "c", "f"]) for (const c of s.cons) if (c.ty === kind) out.push(`alter table public.${q(c.t)} add constraint ${q(c.n)} ${c.d};`);
  out.push(...s.idx.map((d) => `${d};`), ...s.funcs.map((d) => `${d};`), ...s.trg.map((d) => `${d};`));
  for (const t of s.tables) if (t.rls) out.push(`alter table public.${q(t.t)} enable row level security;`);
  for (const p of s.pol) {
    out.push(`create policy ${q(p.n)} on public.${q(p.t)} as ${p.p} for ${p.c} to ${p.r.replace(/[{}]/g, "")}${p.q ? ` using (${p.q})` : ""}${p.w ? ` with check (${p.w})` : ""};`);
  }
  for (const t of s.tacl) out.push(...grants(t.acl, `public.${q(t.t)}`));
  for (const c of s.cacl) out.push(...grants(c.acl, `public.${q(c.t)}`, c.c));
  for (const f of s.facl) {
    out.push(`revoke all on function public.${f.f} from public;`);
    for (const one of f.acl.replace(/^\{|\}$/g, "").split(",")) {
      const who = one.split("=")[0];
      if (one.includes("=X") && who !== "postgres") out.push(`grant execute on function public.${f.f} to ${who || "public"};`);
    }
  }
  return out.join("\n");
}

// ─── The PostgREST dialect the game speaks ──────────────────────────────────
/** Split on commas that are not inside brackets or quotes. */
function parts(text) {
  const out = []; let depth = 0, quoted = false, cur = "";
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && ch === "(") depth++;
    if (!quoted && ch === ")") depth--;
    if (ch === "," && !depth && !quoted) { out.push(cur); cur = ""; } else cur += ch;
  }
  return cur ? [...out, cur] : out;
}
class Unsupported extends Error {}

function makeRest(pg, schema) {
  const columns = Object.fromEntries(schema.map((t) => [t.t, new Set(t.cols)]));

  function condition(col, expr, args) {
    if (expr.startsWith("not.")) return `not (${condition(col, expr.slice(4), args)})`;
    const dot = expr.indexOf("."), op = expr.slice(0, dot), val = expr.slice(dot + 1);
    const bind = (v) => { args.push(v); return `$${args.length}`; };
    const cmp = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" }[op];
    // Text parameters take the column's own type, exactly as a typed literal would.
    if (cmp) return `${col} ${cmp} ${bind(val)}`;
    if (op === "is" && /^(null|true|false)$/.test(val)) return `${col} is ${val}`;
    if (op === "in") {
      const list = parts(val.slice(1, -1)).map((v) => v.replace(/^"|"$/g, ""));
      return list.length ? `${col} in (${list.map(bind).join(",")})` : "false";
    }
    throw new Unsupported(`filter ${op}`);
  }

  /** One level of a select list. `from` = table, `as` = its alias in the query. */
  function selectList(from, as, list, filters, args, depth = 0) {
    const cols = [], where = [];
    for (const item of parts(list.replace(/\s+/g, ""))) {
      const m = item.match(/^(?:(\w+):)?(\w+)((?:!\w+)*)\((.*)\)$/);
      if (!m) {
        if (item === "*") { cols.push(`${as}.*`); continue; }
        if (!/^\w+$/.test(item)) throw new Unsupported(`select ${item}`);
        cols.push(`${as}.${q(item)}`); continue;
      }
      const [, alias, rel, hints, inner] = m, name = alias ?? rel, sub = `e${depth}_${cols.length}`;
      const hint = hints.split("!").filter((h) => h && h !== "inner" && h !== "left")[0];
      const mine = pg.fks.filter((k) => k.from === from && k.to === rel && (!hint || k.col === hint || k.name === hint));
      const theirs = pg.fks.filter((k) => k.from === rel && k.to === from && (!hint || k.col === hint || k.name === hint));
      if (mine.length + theirs.length !== 1) throw Object.assign(new Error(`Could not embed '${rel}' in '${from}': ${mine.length + theirs.length} relationships found`), { code: mine.length + theirs.length ? "PGRST201" : "PGRST200" });
      const on = mine[0] ? `${sub}.id = ${as}.${q(mine[0].col)}` : `${sub}.${q(theirs[0].col)} = ${as}.id`;
      const own = filters.filter(([k]) => k.startsWith(`${name}.`)).map(([k, v]) => condition(`${sub}.${q(k.slice(name.length + 1))}`, v, args));
      const test = [on, ...own].join(" and ");
      if (inner === "count") cols.push(`(select json_build_array(json_build_object('count', count(*))) from public.${q(rel)} ${sub} where ${test}) as ${q(name)}`);
      else {
        const deeper = selectList(rel, sub, inner || "*", [], args, depth + 1);
        const row = `select ${deeper.cols.join(", ")} from public.${q(rel)} ${sub} where ${[test, ...deeper.where].join(" and ")}`;
        cols.push(mine[0] ? `(select row_to_json(x) from (${row}) x) as ${q(name)}` : `(select coalesce(json_agg(x), '[]') from (${row}) x) as ${q(name)}`);
      }
      if (hints.includes("!inner")) where.push(`exists (select 1 from public.${q(rel)} ${sub} where ${test})`);
    }
    return { cols, where };
  }

  return async function rest(method, path, query, headers, body) {
    const claims = claimsOf((headers.authorization ?? "").replace(/^Bearer /i, "")) ?? { role: "anon" };
    const role = ["anon", "authenticated", "service_role"].includes(claims.role) ? claims.role : "anon";
    const prefer = headers.prefer ?? "", one = (headers.accept ?? "").includes("vnd.pgrst.object");
    const args = [], special = new Set(["select", "order", "limit", "offset", "on_conflict", "columns", "or"]);
    const run = (sql, values = args) => pg.db.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
      await tx.exec(`set local role ${role}`);
      return tx.query(sql, values);
    });

    if (path.startsWith("rpc/")) {
      const fn = path.slice(4), names = Object.keys(body ?? {});
      const { rows } = await run(`select to_json(public.${q(fn)}(${names.map((n, i) => `${q(n)} => $${i + 1}`).join(", ")}))::text as r`,
        names.map((n) => typeof body[n] === "object" && body[n] !== null ? JSON.stringify(body[n]) : body[n]));
      return { status: 200, text: rows[0].r ?? "null" };
    }

    const table = path;
    if (!columns[table]) throw Object.assign(new Error(`Could not find the table 'public.${table}'`), { code: "PGRST205" });
    const filters = [...query].filter(([k]) => !special.has(k));
    const where = () => [
      ...filters.filter(([k]) => !k.includes(".")).map(([k, v]) => condition(`t.${q(k)}`, v, args)),
      ...query.getAll("or").map((v) => `(${parts(v.slice(1, -1)).map((p) => { const d = p.indexOf("."); return condition(`t.${q(p.slice(0, d))}`, p.slice(d + 1), args); }).join(" or ")})`),
    ];
    const known = (rows) => {
      const names = [...new Set(rows.flatMap(Object.keys))];
      return names;
    };
    let source, extra = [];
    if (method === "GET" || method === "HEAD") { source = `select t.* from public.${q(table)} t`; extra = where(); }
    else if (method === "POST") {
      const rows = Array.isArray(body) ? body : [body], names = known(rows), cols = names.map(q).join(", ");
      args.push(JSON.stringify(rows));
      const target = query.get("on_conflict"), dup = prefer.includes("resolution=");
      const conflict = !dup ? "" : ` on conflict ${target ? `(${target.split(",").map(q).join(",")})` : "(id)"} do ${prefer.includes("ignore") ? "nothing" : `update set ${names.map((n) => `${q(n)} = excluded.${q(n)}`).join(", ")}`}`;
      source = `insert into public.${q(table)} as t (${cols}) select ${cols} from json_populate_recordset(null::public.${q(table)}, $1::json)${conflict}`;
    } else if (method === "PATCH") {
      const names = known([body]); args.push(JSON.stringify(body));
      source = `update public.${q(table)} t set ${names.map((n) => `${q(n)} = p.${q(n)}`).join(", ")} from json_populate_record(null::public.${q(table)}, $1::json) p`;
      const w = where(); source += w.length ? ` where ${w.join(" and ")}` : "";
    } else if (method === "DELETE") { const w = where(); source = `delete from public.${q(table)} t${w.length ? ` where ${w.join(" and ")}` : ""}`; }
    else throw new Unsupported(method);

    const write = method !== "GET" && method !== "HEAD";
    if (write && !prefer.includes("return=representation")) { await run(source); return { status: method === "POST" ? 201 : 204, text: "" }; }

    const list = selectList(table, "t", query.get("select") ?? "*", filters, args);
    const all = [...extra, ...list.where], tail = [];
    if (query.get("order")) tail.push(`order by ${query.get("order").split(",").map((o) => { const [c, ...m] = o.split("."); return `t.${q(c)} ${m.includes("desc") ? "desc" : "asc"}${m.includes("nullsfirst") ? " nulls first" : m.includes("nullslast") ? " nulls last" : ""}`; }).join(", ")}`);
    if (query.get("limit")) tail.push(`limit ${Number(query.get("limit"))}`);
    if (query.get("offset")) tail.push(`offset ${Number(query.get("offset"))}`);
    const cond = all.length ? ` where ${all.join(" and ")}` : "";
    const sql = write
      ? `with t as (${source} returning t.*) select coalesce(json_agg(r), '[]')::text as r, count(*)::int as n from (select ${list.cols.join(", ")} from t${cond} ${tail.join(" ")}) r`
      : `select coalesce(json_agg(r), '[]')::text as r, count(*)::int as n${prefer.includes("count=") ? `, (select count(*)::int from public.${q(table)} t${cond}) as total` : ""} from (select ${list.cols.join(", ")} from public.${q(table)} t${cond} ${tail.join(" ")}) r`;
    const { rows: [res] } = await run(sql);
    const range = `${res.n ? `0-${res.n - 1}` : "*"}/${res.total ?? "*"}`;
    if (one) {
      if (res.n !== 1) return { status: 406, text: JSON.stringify({ code: "PGRST116", message: "Cannot coerce the result to a single JSON object", details: `The result contains ${res.n} rows`, hint: null }) };
      return { status: write && method === "POST" ? 201 : 200, text: res.r.replace(/^\s*\[/, "").replace(/\]\s*$/, ""), range };
    }
    return { status: method === "POST" ? 201 : 200, text: res.r, range };
  };
}

// ─── Server ─────────────────────────────────────────────────────────────────
export async function startDatabase({ port, repo }) {
  const snapshot = JSON.parse(readFileSync(new URL("./live-schema.json", import.meta.url), "utf8"));
  const db = new PGlite();
  await db.exec("set timezone = 'UTC';");
  await db.exec(buildSql(snapshot));
  // A migration newer than the snapshot is applied on top, as the owner would.
  const dir = join(repo, "supabase/migrations");
  const fresh = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".sql") && !snapshot.migrations.includes(f)) : [];
  for (const f of fresh) await db.exec(readFileSync(join(dir, f), "utf8"));
  const { rows: schema } = await db.query("select table_name t, array_agg(column_name::text) cols from information_schema.columns where table_schema = 'public' group by 1");
  const { rows: fks } = await db.query(`select c.conname name, c.conrelid::regclass::text "from", c.confrelid::regclass::text "to", a.attname col
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1] where c.contype = 'f'`);
  const rest = makeRest({ db, fks }, schema);

  const accounts = new Map(), problems = [];
  const userJson = (u) => ({ id: u.id, aud: "authenticated", role: "authenticated", email: u.email, app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x"), chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString(), body = raw ? JSON.parse(raw) : undefined;
    const cors = { "access-control-allow-origin": req.headers.origin ?? "*", "access-control-allow-headers": req.headers["access-control-request-headers"] ?? "*", "access-control-allow-methods": "*", "access-control-expose-headers": "*" };
    const send = (status, text, more) => { res.writeHead(status, { "content-type": "application/json", ...cors, ...more }); res.end(req.method === "HEAD" ? undefined : text); };
    if (req.method === "OPTIONS") return send(200, "");
    try {
      if (url.pathname === "/auth/v1/token") {
        const u = url.searchParams.get("grant_type") === "refresh_token" ? [...accounts.values()].find((a) => a.id === body.refresh_token)
          : accounts.get(body.email);
        if (!u || (body.password !== undefined && u.password !== body.password)) return send(400, JSON.stringify({ code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" }));
        return send(200, JSON.stringify({ access_token: sign({ sub: u.id, role: "authenticated", aud: "authenticated", email: u.email, session_id: u.id }), token_type: "bearer", expires_in: 7200, expires_at: Math.floor(Date.now() / 1000) + 7200, refresh_token: u.id, user: userJson(u) }));
      }
      if (url.pathname === "/auth/v1/user") {
        const c = claimsOf((req.headers.authorization ?? "").replace(/^Bearer /i, "")), u = c && [...accounts.values()].find((a) => a.id === c.sub);
        return u ? send(200, JSON.stringify(userJson(u))) : send(401, JSON.stringify({ code: 401, error_code: "bad_jwt", msg: "invalid JWT" }));
      }
      if (url.pathname.startsWith("/rest/v1/")) {
        const r = await rest(req.method, decodeURIComponent(url.pathname.slice(9)), url.searchParams, req.headers, body);
        return send(r.status, r.text, r.range ? { "content-range": r.range } : {});
      }
      problems.push(`${req.method} ${url.pathname}：測試用資料庫沒有這個功能`);
      send(404, JSON.stringify({ message: "not part of the playtest database" }));
    } catch (e) {
      // A refusal the real database would also give, or a gap in this stand-in.
      const what = e instanceof Unsupported ? "測試用資料庫看不懂這個查詢" : "資料庫拒絕";
      problems.push(`${what}：${req.method} ${url.pathname} — ${e.code ?? ""} ${e.message}`);
      const status = e.code === "42501" ? 403 : e.code === "23505" ? 409 : e.code === "PGRST205" ? 404 : 400;
      send(status, JSON.stringify({ code: e.code ?? "playtest", message: e.message, details: e.detail ?? null, hint: e.hint ?? null }));
    }
  });
  // Chat's live channel: accept it and answer the handshake, nothing more.
  const wss = new WebSocketServer({ server });
  wss.on("connection", (ws) => ws.on("message", (m) => {
    let msg; try { msg = JSON.parse(m.toString()); } catch { return; }
    if (Array.isArray(msg)) ws.send(JSON.stringify([msg[0], msg[1], msg[2], "phx_reply", { status: "ok", response: { postgres_changes: [] } }]));
    else ws.send(JSON.stringify({ topic: msg.topic, event: "phx_reply", payload: { status: "ok", response: { postgres_changes: [] } }, ref: msg.ref, join_ref: msg.join_ref }));
  }));
  await new Promise((ok, no) => server.once("error", no).listen(port, "127.0.0.1", ok));

  return {
    fresh, problems,
    async addAccount(email, password, username) {
      const id = randomUUID(); accounts.set(email, { id, email, password });
      await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [id, email, JSON.stringify({ username })]);
      return id;
    },
    query: async (sql, values) => (await db.query(sql, values)).rows,
    async stop() { wss.clients.forEach((c) => c.terminate()); server.closeAllConnections(); server.close(); await db.close(); },
  };
}
