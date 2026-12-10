import express from "express";
import { createServer as createViteServer } from "vite";
import Database from "better-sqlite3";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import cors from "cors";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";

dotenv.config();

// ── Supabase Admin Client (server-side only) ───────────────────────────────
const supabaseAdmin = (() => {
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
})();

const DEFAULT_COMPANY_ID = "itmanage";
const BOOTSTRAP_SUPERADMINS = new Set(["nairtonbraga00@gmail.com"]);

function normalizeEmail(email?: string | null) {
  return (email || "").trim().toLowerCase();
}

function isBootstrapSuperadmin(email?: string | null) {
  return BOOTSTRAP_SUPERADMINS.has(normalizeEmail(email));
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const db = new Database("database.sqlite");
const JWT_SECRET = process.env.JWT_SECRET || "itticket-secret-key-2026";

// Initialize Database
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE,
    password TEXT,
    displayName TEXT,
    role TEXT,
    associatedClient TEXT
  );

  CREATE TABLE IF NOT EXISTS tickets (
    id TEXT PRIMARY KEY,
    title TEXT,
    description TEXT,
    client TEXT,
    status TEXT,
    category TEXT,
    responsible TEXT,
    sla TEXT,
    createdAt TEXT,
    updatedAt TEXT,
    updates TEXT,
    attachments TEXT,
    history TEXT,
    archived INTEGER DEFAULT 0,
    totalHours REAL DEFAULT 0,
    billedHours REAL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS settings (
    id TEXT PRIMARY KEY,
    webhookUrl TEXT,
    clientLogos TEXT,
    clientResponsibles TEXT,
    customClients TEXT,
    customCategories TEXT,
    responsiblePhones TEXT
  );

  CREATE TABLE IF NOT EXISTS schedules (
    id TEXT PRIMARY KEY,
    analyst TEXT,
    date TEXT,
    endDate TEXT,
    shift TEXT
  );
`);

// Migration: Add missing columns if they don't exist
const tableInfo = db.prepare("PRAGMA table_info(tickets)").all();
const columns = tableInfo.map((c: any) => c.name);

if (!columns.includes("archived")) {
  db.exec("ALTER TABLE tickets ADD COLUMN archived INTEGER DEFAULT 0");
  console.log("Migration: Added archived column to tickets table.");
}
if (!columns.includes("totalHours")) {
  db.exec("ALTER TABLE tickets ADD COLUMN totalHours REAL DEFAULT 0");
  console.log("Migration: Added totalHours column to tickets table.");
}
if (!columns.includes("billedHours")) {
  db.exec("ALTER TABLE tickets ADD COLUMN billedHours REAL DEFAULT 0");
  console.log("Migration: Added billedHours column to tickets table.");
}

// Migration for users table
const userTableInfo = db.prepare("PRAGMA table_info(users)").all();
const userColumns = userTableInfo.map((c: any) => c.name);

if (!userColumns.includes("associatedClient")) {
  db.exec("ALTER TABLE users ADD COLUMN associatedClient TEXT");
  console.log("Migration: Added associatedClient column to users table.");
}

// Migration for settings table
const settingsTableInfo = db.prepare("PRAGMA table_info(settings)").all();
const settingsColumns = settingsTableInfo.map((c: any) => c.name);

if (!settingsColumns.includes("customClients")) {
  db.exec("ALTER TABLE settings ADD COLUMN customClients TEXT");
  console.log("Migration: Added customClients column to settings table.");
}
if (!settingsColumns.includes("customCategories")) {
  db.exec("ALTER TABLE settings ADD COLUMN customCategories TEXT");
  console.log("Migration: Added customCategories column to settings table.");
}
if (!settingsColumns.includes("responsiblePhones")) {
  db.exec("ALTER TABLE settings ADD COLUMN responsiblePhones TEXT");
  console.log("Migration: Added responsiblePhones column to settings table.");
}

// Migration for schedules table
const schedulesTableInfo = db.prepare("PRAGMA table_info(schedules)").all();
const schedulesColumns = schedulesTableInfo.map((c: any) => c.name);

if (!schedulesColumns.includes("endDate")) {
  db.exec("ALTER TABLE schedules ADD COLUMN endDate TEXT");
  console.log("Migration: Added endDate column to schedules table.");
}

// Seed default admin if not exists
const adminEmail = "NairtonBraga00@gmail.com";
const hashedPassword = bcrypt.hashSync("admin123", 10);
const adminExists = db.prepare("SELECT * FROM users WHERE LOWER(email) = LOWER(?)").get(adminEmail);

if (!adminExists) {
  db.prepare("INSERT INTO users (id, email, password, displayName, role) VALUES (?, ?, ?, ?, ?)").run(
    "admin-id",
    adminEmail,
    hashedPassword,
    "Nairton Braga",
    "admin"
  );
  console.log("Admin user created.");
} else {
  // Force update password to ensure it's admin123
  db.prepare("UPDATE users SET password = ? WHERE LOWER(email) = LOWER(?)").run(hashedPassword, adminEmail);
  console.log("Admin password updated.");
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(cors());
  app.use(express.json());

  // Health check
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  const ensureDefaultCompany = async () => {
    if (!supabaseAdmin) return;

    const defaultCompany = {
      id: DEFAULT_COMPANY_ID,
      name: "IT Manage",
      active: true,
      settings: { webhookUrl: "", customClients: [], customCategories: [] },
    };

    // ignoreDuplicates: true → só insere se não existir; nunca sobrescreve settings salvos
    const { error } = await supabaseAdmin
      .from("companies")
      .upsert(defaultCompany, { onConflict: "id", ignoreDuplicates: true });

    if (error) {
      throw new Error(`Erro ao garantir empresa padrão: ${error.message}`);
    }
  };

  // Auth Middleware
  const authenticateToken = (req: any, res: any, next: any) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) return res.sendStatus(401);

    jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
      if (err) return res.sendStatus(403);
      req.user = user;
      next();
    });
  };

  // Auth Routes
  app.post("/api/login", (req, res) => {
    const email = (req.body.email || "").trim();
    const password = (req.body.password || "").trim();
    
    console.log(`Login attempt for: [${email}] (length: ${email.length})`);
    
    // EMERGENCY BYPASS for the main admin
    if (email.toLowerCase() === "nairtonbraga00@gmail.com" && password === "admin123") {
      console.log("Emergency bypass triggered for admin.");
      let user: any = db.prepare("SELECT * FROM users WHERE LOWER(email) = LOWER(?)").get(email);
      
      // If for some reason the user was deleted from DB, recreate it
      if (!user) {
        const id = "admin-id";
        const hashedPassword = bcrypt.hashSync("admin123", 10);
        db.prepare("INSERT INTO users (id, email, password, displayName, role) VALUES (?, ?, ?, ?, ?)").run(
          id, email, hashedPassword, "Nairton Braga", "admin"
        );
        user = db.prepare("SELECT * FROM users WHERE id = ?").get(id);
      }
      
      const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET);
      const { password: _, ...userWithoutPassword } = user;
      return res.json({ token, user: userWithoutPassword });
    }

    // Normal login flow
    const user: any = db.prepare("SELECT * FROM users WHERE LOWER(email) = LOWER(?)").get(email);

    if (!user) {
      console.log(`User not found in DB: ${email}`);
      return res.status(401).json({ message: "Credenciais inválidas" });
    }

    const passwordMatch = bcrypt.compareSync(password, user.password);
    console.log(`Password match for ${email}: ${passwordMatch}`);

    if (!passwordMatch) {
      return res.status(401).json({ message: "Credenciais inválidas" });
    }

    const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET);
    const { password: _, ...userWithoutPassword } = user;
    res.json({ token, user: userWithoutPassword });
  });

  app.post("/api/register", (req, res) => {
    const { email, password, displayName, role, associatedClient } = req.body;
    const id = Math.random().toString(36).substring(2, 15);
    const hashedPassword = bcrypt.hashSync(password, 10);

    try {
      db.prepare("INSERT INTO users (id, email, password, displayName, role, associatedClient) VALUES (?, ?, ?, ?, ?, ?)").run(
        id, email, hashedPassword, displayName, role || 'client', associatedClient || null
      );
      res.status(201).json({ message: "Usuário criado com sucesso" });
    } catch (error) {
      res.status(400).json({ message: "Erro ao criar usuário. E-mail já existe?" });
    }
  });

  app.post("/api/auth/sync-profile", async (req: any, res) => {
    if (!supabaseAdmin) {
      return res.status(503).json({ message: "SUPABASE_SERVICE_ROLE_KEY não configurada no servidor." });
    }

    const authHeader = req.headers["authorization"];
    const token = authHeader?.split(" ")[1];
    if (!token) return res.sendStatus(401);

    const { data: { user: authUser }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !authUser) return res.sendStatus(403);

    const { data: existingProfile, error: profileLookupError } = await supabaseAdmin
      .from("profiles")
      .select("*")
      .eq("id", authUser.id)
      .maybeSingle();

    if (profileLookupError) {
      return res.status(400).json({ message: profileLookupError.message });
    }

    const forcedSuperadmin = isBootstrapSuperadmin(authUser.email);
    const companyId = existingProfile?.company_id || DEFAULT_COMPANY_ID;

    if (companyId === DEFAULT_COMPANY_ID) {
      await ensureDefaultCompany();
    }

    const profilePayload = {
      id: authUser.id,
      company_id: companyId,
      email: authUser.email || existingProfile?.email || "",
      display_name:
        existingProfile?.display_name ||
        authUser.user_metadata?.full_name ||
        authUser.user_metadata?.name ||
        authUser.email?.split("@")[0] ||
        "Usuário",
      role: forcedSuperadmin ? "superadmin" : existingProfile?.role || "pending",
      associated_client: existingProfile?.associated_client ?? null,
    };

    const { data: savedProfile, error: upsertError } = await supabaseAdmin
      .from("profiles")
      .upsert(profilePayload, { onConflict: "id" })
      .select("*")
      .single();

    if (upsertError) {
      return res.status(400).json({ message: upsertError.message });
    }

    const { data: companyRow } = await supabaseAdmin
      .from("companies")
      .select("*")
      .eq("id", profilePayload.company_id)
      .maybeSingle();

    res.json({ profile: savedProfile, company: companyRow || null });
  });

  app.get("/api/users", authenticateToken, (req: any, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const users = db.prepare("SELECT id, email, displayName, role, associatedClient FROM users").all();
    res.json(users);
  });

  app.delete("/api/users/:id", authenticateToken, (req: any, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    db.prepare("DELETE FROM users WHERE id = ?").run(req.params.id);
    res.json({ message: "Usuário excluído" });
  });

  // Ticket Routes
  app.get("/api/tickets", authenticateToken, (req: any, res) => {
    let tickets;
    const archived = req.query.archived === 'true' ? 1 : 0;
    
    if (req.user.role === 'admin' || req.user.role === 'user') {
      tickets = db.prepare("SELECT * FROM tickets WHERE archived = ? ORDER BY createdAt DESC").all(archived);
    } else {
      const user: any = db.prepare("SELECT associatedClient FROM users WHERE id = ?").get(req.user.id);
      tickets = db.prepare("SELECT * FROM tickets WHERE client = ? AND archived = ? ORDER BY createdAt DESC").all(user.associatedClient, archived);
    }
    
    // Parse JSON strings back to objects
    const parsedTickets = tickets.map((t: any) => ({
      ...t,
      updates: JSON.parse(t.updates || "[]"),
      attachments: JSON.parse(t.attachments || "[]"),
      history: JSON.parse(t.history || "[]")
    }));
    
    res.json(parsedTickets);
  });

  app.post("/api/tickets/archive-old", authenticateToken, (req: any, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'user') return res.sendStatus(403);
    
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const dateStr = sevenDaysAgo.toISOString();

    // Archive tickets that are 'Resolvido' and updatedAt is older than 7 days
    const result = db.prepare(`
      UPDATE tickets 
      SET archived = 1 
      WHERE status = 'Resolvido' AND updatedAt < ? AND archived = 0
    `).run(dateStr);

    res.json({ message: `${result.changes} chamados arquivados.` });
  });

  app.post("/api/tickets", authenticateToken, (req, res) => {
    const ticket = req.body;
    const id = ticket.id || Math.random().toString(36).substring(2, 15);
    const now = new Date().toISOString();
    
    const history = [{
      action: "Criado",
      user: ticket.author || "Sistema",
      timestamp: now,
      details: "Chamado aberto"
    }];

    db.prepare(`
      INSERT INTO tickets (id, title, description, client, status, category, responsible, sla, createdAt, updatedAt, updates, attachments, history, totalHours, billedHours)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      ticket.title,
      ticket.description || "",
      ticket.client,
      ticket.status,
      ticket.category || "",
      ticket.responsible || "",
      ticket.sla || "",
      ticket.createdAt || now,
      ticket.updatedAt || now,
      JSON.stringify(ticket.updates || []),
      JSON.stringify(ticket.attachments || []),
      JSON.stringify(history),
      ticket.totalHours || 0,
      ticket.billedHours || 0
    );
    
    res.status(201).json({ id });
  });

  app.put("/api/tickets/:id", authenticateToken, (req, res) => {
    const { id } = req.params;
    const updates = req.body;
    const now = new Date().toISOString();
    
    // Get current ticket state for history tracking
    const currentTicket: any = db.prepare("SELECT * FROM tickets WHERE id = ?").get(id);
    if (!currentTicket) return res.status(404).json({ message: "Ticket não encontrado" });

    const history = JSON.parse(currentTicket.history || "[]");
    const changes: string[] = [];

    // Build dynamic update query
    const fields = Object.keys(updates).filter(k => k !== 'id' && k !== 'history' && k !== 'author');
    if (fields.length === 0) return res.json({ message: "Nenhuma alteração enviada" });

    // Track changes for history
    fields.forEach(field => {
      let oldValue = currentTicket[field];
      let newValue = updates[field];
      
      // Handle JSON fields
      if (field === 'updates' || field === 'attachments') {
        oldValue = JSON.parse(oldValue || "[]").length;
        newValue = (newValue || []).length;
        if (oldValue !== newValue) {
          changes.push(`${field === 'updates' ? 'Comentário' : 'Anexo'} adicionado`);
        }
      } else if (oldValue !== newValue) {
        changes.push(`${field}: ${oldValue} -> ${newValue}`);
      }
    });

    if (changes.length > 0) {
      history.push({
        action: "Atualizado",
        user: updates.author || "Sistema",
        timestamp: now,
        details: changes.join(", ")
      });
    }

    const setClause = fields.map(f => `${f} = ?`).join(", ") + ", updatedAt = ?, history = ?";
    const values = fields.map(f => {
      if (f === 'updates' || f === 'attachments') return JSON.stringify(updates[f]);
      return updates[f];
    });
    values.push(now, JSON.stringify(history), id);

    db.prepare(`UPDATE tickets SET ${setClause} WHERE id = ?`).run(...values);
    
    res.json({ message: "Ticket atualizado" });
  });
  
  app.delete("/api/tickets/:id", authenticateToken, (req: any, res) => {
    const { id } = req.params;
    const userRole = req.user.role;
    
    // Only admins or users can delete tickets
    if (userRole !== 'admin' && userRole !== 'user') {
      return res.status(403).json({ message: "Sem permissão para excluir chamados" });
    }
    
    db.prepare("DELETE FROM tickets WHERE id = ?").run(id);
    res.json({ message: "Ticket excluído com sucesso" });
  });

  // Settings Routes
  app.get("/api/settings", authenticateToken, (req, res) => {
    const settings: any = db.prepare("SELECT * FROM settings WHERE id = 'global'").get();
    if (!settings) return res.json({});
    res.json({
      ...settings,
      clientLogos: JSON.parse(settings.clientLogos || "{}"),
      clientResponsibles: JSON.parse(settings.clientResponsibles || "{}"),
      customClients: JSON.parse(settings.customClients || "[]"),
      customCategories: JSON.parse(settings.customCategories || "[]"),
      responsiblePhones: JSON.parse(settings.responsiblePhones || "{}")
    });
  });

  app.post("/api/settings", authenticateToken, (req, res) => {
    const settings = req.body;
    db.prepare(`
      INSERT OR REPLACE INTO settings (id, webhookUrl, clientLogos, clientResponsibles, customClients, customCategories, responsiblePhones)
      VALUES ('global', ?, ?, ?, ?, ?, ?)
    `).run(
      settings.webhookUrl || "",
      JSON.stringify(settings.clientLogos || {}),
      JSON.stringify(settings.clientResponsibles || {}),
      JSON.stringify(settings.customClients || []),
      JSON.stringify(settings.customCategories || []),
      JSON.stringify(settings.responsiblePhones || {})
    );
    res.json({ message: "Configurações salvas" });
  });

  // Schedule Routes
  app.get("/api/schedules", authenticateToken, (req, res) => {
    const schedules = db.prepare("SELECT * FROM schedules ORDER BY date ASC").all();
    res.json(schedules);
  });

  app.post("/api/schedules", authenticateToken, (req: any, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { analyst, date, endDate, shift } = req.body;
    const id = Math.random().toString(36).substring(2, 15);
    
    db.prepare("INSERT INTO schedules (id, analyst, date, endDate, shift) VALUES (?, ?, ?, ?, ?)").run(
      id, analyst, date, endDate || null, shift
    );
    
    res.status(201).json({ id, analyst, date, endDate, shift });
  });

  app.delete("/api/schedules/:id", authenticateToken, (req: any, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    db.prepare("DELETE FROM schedules WHERE id = ?").run(req.params.id);
    res.json({ message: "Escala excluída" });
  });

  // ── Supabase Admin: listar usuários ─────────────────────────────────────
  app.get("/api/admin/list-users", async (req: any, res) => {
    if (!supabaseAdmin) {
      return res.status(503).json({ message: "SUPABASE_SERVICE_ROLE_KEY não configurada no servidor." });
    }

    const authHeader = req.headers["authorization"];
    const token = authHeader?.split(" ")[1];
    if (!token) return res.sendStatus(401);

    const { data: { user: caller }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !caller) {
      console.error("[list-users] auth.getUser falhou:", authError?.message);
      return res.sendStatus(403);
    }

    console.log("[list-users] caller:", caller.id, caller.email);

    // Verificar role em profiles primeiro, depois fallback para users
    let callerRole: string | null = null;
    let callerCompanyId: string | null = null;

    const { data: callerProfile, error: profileLookupError } = await supabaseAdmin
      .from("profiles")
      .select("role, company_id")
      .eq("id", caller.id)
      .single();

    console.log("[list-users] profiles lookup:", callerProfile, profileLookupError?.message);

    if (callerProfile) {
      callerRole = callerProfile.role;
      callerCompanyId = callerProfile.company_id;
    } else {
      const { data: callerUser, error: userLookupError } = await supabaseAdmin
        .from("users")
        .select("role, company_id")
        .eq("id", caller.id)
        .single();
      console.log("[list-users] users lookup:", callerUser, userLookupError?.message);
      if (callerUser) {
        callerRole = callerUser.role;
        callerCompanyId = callerUser.company_id;
      }
    }

    console.log("[list-users] callerRole:", callerRole);

    if (!callerRole || !["admin", "superadmin"].includes(callerRole)) {
      console.error("[list-users] acesso negado - role:", callerRole);
      return res.sendStatus(403);
    }

    const companyId = (req.query.companyId as string) || callerCompanyId;

    // Buscar em profiles; completar com users caso faltem registros
    let q = supabaseAdmin.from("users").select("*");
    if (companyId) {
      q = q.eq("company_id", companyId);
    }

    const { data: usersData, error: usersError } = await q;

    let q2 = supabaseAdmin.from("profiles").select("*");
    if (companyId) {
      q2 = q2.eq("company_id", companyId);
    }
    const { data: profilesData } = await q2;

    if (usersError && !profilesData) {
      return res.status(500).json({ message: usersError.message });
    }

    // Mesclar: priorizar users, complementar com profiles não presentes
    const usersMap = new Map((usersData || []).map((u: any) => [u.id, u]));
    for (const p of (profilesData || [])) {
      if (!usersMap.has(p.id)) usersMap.set(p.id, p);
    }

    res.json(Array.from(usersMap.values()));
  });

  app.post("/api/admin/create-user", async (req: any, res) => {
    if (!supabaseAdmin) {
      return res.status(503).json({ message: "SUPABASE_SERVICE_ROLE_KEY não configurada no servidor." });
    }

    // Validar token Supabase do requisitante
    const authHeader = req.headers["authorization"];
    const token = authHeader?.split(" ")[1];
    if (!token) return res.sendStatus(401);

    const { data: { user: caller }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !caller) return res.sendStatus(403);

    // Verificar se o requisitante é admin/superadmin
    const { data: callerProfile } = await supabaseAdmin
      .from("profiles")
      .select("role")
      .eq("id", caller.id)
      .single();

    if (!callerProfile || !["admin", "superadmin"].includes(callerProfile.role)) {
      return res.sendStatus(403);
    }

    const { email, password, displayName, role, companyId, associatedClient } = req.body;
    if (!email || !password || !displayName) {
      return res.status(400).json({ message: "email, password e displayName são obrigatórios." });
    }

    // Criar usuário no Supabase Auth
    const { data, error: createError } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { display_name: displayName },
    });

    if (createError) {
      return res.status(400).json({ message: createError.message });
    }

    const userPayload = {
      id: data.user.id,
      email,
      display_name: displayName,
      role: role || "pending",
      company_id: companyId || null,
      associated_client: associatedClient || null,
    };

    // Criar perfil na tabela profiles
    const { error: profileError } = await supabaseAdmin.from("profiles").insert(userPayload);
    if (profileError) {
      return res.status(400).json({ message: profileError.message });
    }

    // Espelhar em public.users
    const { error: usersError } = await supabaseAdmin.from("users").insert(userPayload);
    if (usersError) {
      console.warn("Aviso: falha ao inserir em public.users:", usersError.message);
    }

    res.status(201).json({ message: "Usuário criado com sucesso", uid: data.user.id });
  });

  app.put("/api/admin/update-user/:uid", async (req: any, res) => {
    if (!supabaseAdmin) {
      return res.status(503).json({ message: "SUPABASE_SERVICE_ROLE_KEY não configurada no servidor." });
    }

    const authHeader = req.headers["authorization"];
    const token = authHeader?.split(" ")[1];
    if (!token) return res.sendStatus(401);

    const { data: { user: caller }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !caller) return res.sendStatus(403);

    const { data: callerProfile } = await supabaseAdmin
      .from("profiles")
      .select("role")
      .eq("id", caller.id)
      .single();

    if (!callerProfile || !["admin", "superadmin"].includes(callerProfile.role)) {
      return res.sendStatus(403);
    }

    const { uid } = req.params;
    const { displayName, role, associatedClient, companyId } = req.body;

    const payload: Record<string, any> = {};
    if (displayName !== undefined) payload.display_name = displayName;
    if (role !== undefined)        payload.role = role;
    if (associatedClient !== undefined) payload.associated_client = associatedClient ?? null;
    if (companyId !== undefined)   payload.company_id = companyId ?? null;

    if (Object.keys(payload).length === 0) {
      return res.status(400).json({ message: "Nenhum campo para atualizar." });
    }

    const { error: profileError } = await supabaseAdmin
      .from("profiles")
      .update(payload)
      .eq("id", uid);

    if (profileError) {
      return res.status(400).json({ message: profileError.message });
    }

    // Espelhar em public.users
    const { error: usersError } = await supabaseAdmin
      .from("users")
      .update(payload)
      .eq("id", uid);

    if (usersError) {
      console.warn("Aviso: falha ao atualizar em public.users:", usersError.message);
    }

    res.json({ message: "Usuário atualizado com sucesso" });
  });

  app.delete("/api/admin/delete-user/:uid", async (req: any, res) => {
    if (!supabaseAdmin) {
      return res.status(503).json({ message: "SUPABASE_SERVICE_ROLE_KEY não configurada no servidor." });
    }

    const authHeader = req.headers["authorization"];
    const token = authHeader?.split(" ")[1];
    if (!token) return res.sendStatus(401);

    const { data: { user: caller }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !caller) return res.sendStatus(403);

    const { data: callerProfile } = await supabaseAdmin
      .from("profiles")
      .select("role")
      .eq("id", caller.id)
      .single();

    if (!callerProfile || !["admin", "superadmin"].includes(callerProfile.role)) {
      return res.sendStatus(403);
    }

    const { uid } = req.params;

    // Deletar do Supabase Auth (cascata deleta profiles automaticamente)
    const { error: authDeleteError } = await supabaseAdmin.auth.admin.deleteUser(uid);
    if (authDeleteError) {
      console.warn("Aviso: falha ao deletar do auth:", authDeleteError.message);
    }

    // Deletar de public.users também
    const { error: usersError } = await supabaseAdmin.from("users").delete().eq("id", uid);
    if (usersError) {
      console.warn("Aviso: falha ao deletar de public.users:", usersError.message);
    }

    res.json({ message: "Usuário excluído com sucesso" });
  });

  app.put("/api/admin/rename-client", async (req: any, res) => {
    if (!supabaseAdmin) return res.status(503).json({ message: "Supabase administrativo não configurado." });
    const token = req.headers.authorization?.split(" ")[1];
    if (!token) return res.sendStatus(401);
    const { data: { user: caller }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !caller) return res.sendStatus(403);
    const { data: profile } = await supabaseAdmin.from("profiles")
      .select("role, company_id").eq("id", caller.id).single();
    const { companyId, oldName, newName } = req.body;
    if (![companyId, oldName, newName].every(value => typeof value === "string" && value.trim())) {
      return res.status(400).json({ message: "Empresa e nomes do cliente são obrigatórios." });
    }
    if (!profile || !["admin", "superadmin"].includes(profile.role) ||
        (profile.role !== "superadmin" && profile.company_id !== companyId)) return res.sendStatus(403);
    const { data, error } = await supabaseAdmin.rpc("rename_client", {
      p_company_id: companyId, p_old_name: oldName, p_new_name: newName.trim(),
    });
    if (error) return res.status(400).json({ message: error.message });
    res.json({ settings: data });
  });

  app.put("/api/admin/update-settings", async (req: any, res) => {
    if (!supabaseAdmin) {
      return res.status(503).json({ message: "SUPABASE_SERVICE_ROLE_KEY não configurada no servidor." });
    }

    const authHeader = req.headers["authorization"];
    const token = authHeader?.split(" ")[1];
    if (!token) return res.sendStatus(401);

    const { data: { user: caller }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !caller) return res.sendStatus(403);

    const { data: callerProfile } = await supabaseAdmin
      .from("profiles")
      .select("role, company_id")
      .eq("id", caller.id)
      .single();

    if (!callerProfile || !["admin", "superadmin"].includes(callerProfile.role)) {
      return res.sendStatus(403);
    }

    const { companyId, updates } = req.body;
    if (!companyId || !updates) {
      return res.status(400).json({ message: "companyId e updates são obrigatórios." });
    }

    // Superadmin pode atualizar qualquer empresa; admin só a sua
    if (callerProfile.role !== "superadmin" && callerProfile.company_id !== companyId) {
      return res.sendStatus(403);
    }

    // Lê as settings atuais do banco para preservar campos gerenciados internamente
    const { data: currentCompany, error: readError } = await supabaseAdmin
      .from("companies")
      .select("settings")
      .eq("id", companyId)
      .single();

    if (readError) {
      return res.status(400).json({ message: readError.message });
    }

    const dbSettings: Record<string, any> = currentCompany?.settings || {};

    // Remove campos gerenciados pelo banco antes de fazer o merge
    const { nextTicketId, ticketCounter, lastSlaCheckDate, ...userUpdates } = updates;

    // Merge: DB settings base + apenas os campos alterados pelo usuário
    // Campos do banco (nextTicketId, lastSlaCheckDate) são sempre preservados
    const mergedSettings = {
      ...dbSettings,
      ...userUpdates,
      ...(dbSettings.nextTicketId !== undefined   ? { nextTicketId: dbSettings.nextTicketId }   : {}),
      ...(dbSettings.lastSlaCheckDate !== undefined ? { lastSlaCheckDate: dbSettings.lastSlaCheckDate } : {}),
    };

    const { error } = await supabaseAdmin
      .from("companies")
      .update({ settings: mergedSettings })
      .eq("id", companyId);

    if (error) {
      return res.status(400).json({ message: error.message });
    }

    res.json({ message: "Configurações salvas" });
  });

  app.post("/api/admin/restore-backup", async (req: any, res) => {
    if (!supabaseAdmin) {
      return res.status(503).json({ message: "SUPABASE_SERVICE_ROLE_KEY não configurada no servidor." });
    }

    const authHeader = req.headers["authorization"];
    const token = authHeader?.split(" ")[1];
    if (!token) return res.sendStatus(401);

    const { data: { user: caller }, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !caller) return res.sendStatus(403);

    const { data: callerProfile } = await supabaseAdmin
      .from("profiles")
      .select("role, company_id")
      .eq("id", caller.id)
      .single();

    if (!callerProfile || !["admin", "superadmin"].includes(callerProfile.role)) {
      return res.sendStatus(403);
    }

    const { backupId } = req.body;
    if (!backupId) return res.status(400).json({ message: "backupId é obrigatório." });

    const { data: backup, error: backupError } = await supabaseAdmin
      .from("backups")
      .select("*")
      .eq("id", backupId)
      .single();

    if (backupError || !backup) {
      return res.status(404).json({ message: "Backup não encontrado." });
    }

    const companyId = backup.company_id;

    // Superadmin pode restaurar qualquer empresa; admin só a sua
    if (callerProfile.role !== "superadmin" && callerProfile.company_id !== companyId) {
      return res.sendStatus(403);
    }

    try {
      // Deletar dados atuais (profiles cascateia para auth, mas aqui só limpamos as tabelas)
      await Promise.all([
        supabaseAdmin.from("tickets").delete().eq("company_id", companyId),
        supabaseAdmin.from("profiles").delete().eq("company_id", companyId),
        supabaseAdmin.from("users").delete().eq("company_id", companyId),
        supabaseAdmin.from("schedules").delete().eq("company_id", companyId),
      ]);

      // Restaurar tickets em lotes
      const tickets = backup.tickets || [];
      for (let i = 0; i < tickets.length; i += 400) {
        await supabaseAdmin.from("tickets").insert(tickets.slice(i, i + 400));
      }

      // Restaurar usuários em ambas as tabelas
      const users = backup.users || [];
      for (let i = 0; i < users.length; i += 400) {
        const batch = users.slice(i, i + 400);
        await supabaseAdmin.from("profiles").upsert(batch);
        await supabaseAdmin.from("users").upsert(batch);
      }

      // Restaurar escalas em lotes
      const schedules = backup.schedules || [];
      for (let i = 0; i < schedules.length; i += 400) {
        await supabaseAdmin.from("schedules").insert(schedules.slice(i, i + 400));
      }

      // Restaurar configurações da empresa
      if (backup.company) {
        const { id, ...companyData } = backup.company;
        await supabaseAdmin.from("companies").upsert({ id, ...companyData });
      }

      res.json({ message: "Backup restaurado com sucesso" });
    } catch (err: any) {
      console.error("Erro ao restaurar backup:", err);
      res.status(500).json({ message: err.message || "Erro interno ao restaurar backup" });
    }
  });

  // Webhook Proxy
  app.post("/api/webhook-proxy", async (req, res) => {
    const { url, data, method = 'POST', headers = {} } = req.body;
    if (!url) return res.status(400).json({ error: "URL is required" });

    try {
      console.log(`Proxying ${method} request to: ${url}`);
      
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s timeout

      const fetchOptions: any = {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...headers
        },
        signal: controller.signal
      };

      if (method !== 'GET' && method !== 'HEAD') {
        fetchOptions.body = JSON.stringify(data);
      }

      const response = await fetch(url, fetchOptions);
      clearTimeout(timeoutId);

      const contentType = response.headers.get("content-type");
      let responseData;
      
      if (contentType && contentType.includes("application/json")) {
        responseData = await response.json();
      } else {
        responseData = await response.text();
      }

      if (!response.ok) {
        if (response.status !== 400 && response.status !== 404) {
          console.error(`Target returned error: ${response.status}`, responseData);
        }
        return res.status(response.status).json({ error: responseData });
      }

      res.json(responseData);
    } catch (error: any) {
      console.error('Error in webhook proxy:', error);
      res.status(500).json({ error: error.message });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, "dist")));
    app.get("*all", (req, res) => {
      res.sendFile(path.join(__dirname, "dist", "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
