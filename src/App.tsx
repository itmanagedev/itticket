import React, { useState, useEffect, useMemo, useRef } from "react";
import { 
  Layout, 
  Plus, 
  LogOut, 
  Settings as SettingsIcon, 
  BarChart3, 
  Moon, 
  Sun, 
  Search, 
  Filter, 
  User as UserIcon,
  ChevronRight,
  LayoutDashboard,
  FileText,
  AlertCircle,
  CheckCircle2,
  Clock,
  ShieldAlert,
  Menu,
  X,
  Lock,
  Mail,
  ArrowUpDown,
  Calendar as CalendarIcon,
  RotateCcw
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { Toaster, toast } from "react-hot-toast";
import KanbanBoard from "./components/KanbanBoard";
import TicketList from "./components/TicketList";
import TicketModal from "./components/TicketModal";
import SettingsView from "./components/SettingsView";
import { ReportsView } from "./components/ReportsView";
import { ScheduleView } from "./components/ScheduleView";
import ErrorBoundary from "./components/ErrorBoundary";
import { Ticket, TicketStatus, ClientName, AppSettings, UserProfile, Company } from "./types";
import { CLIENTS, STATUSES, CATEGORIES } from "./constants";
import { getTicketSlaStatus, sendWebhook } from "./utils/ticketUtils";
import { sendWhatsAppNotification } from "./utils/whatsappUtils";
import { startOfMonth, endOfMonth, isWithinInterval, subDays } from "date-fns";
import { getFirestoreDate } from "./utils/dateUtils";
import { supabase } from "./utils/supabase";
import { mapTicket, ticketToRow, mapProfile, profileToRow, mapCompany, mapSchedule } from "./utils/mappers";

const isBootstrapSuperadmin = (email?: string | null) =>
  email?.trim().toLowerCase() === "nairtonbraga00@gmail.com";

const hasMissingTicketColumnError = (error: any, columnName: string) =>
  typeof error?.message === "string" &&
  error.message.includes(`'${columnName}'`) &&
  error.message.toLowerCase().includes("schema cache");

const removeUnsupportedTicketColumns = (row: Record<string, unknown>) => {
  const sanitizedRow = { ...row };
  delete sanitizedRow.in_progress_since;
  return sanitizedRow;
};

export default function App() {
  const [activeTab, setActiveTab] = useState<ClientName | "dashboard" | "reports" | "settings" | "schedule">("dashboard");
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [user, setUser] = useState<any>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [company, setCompany] = useState<Company | null>(null);
  const [loading, setLoading] = useState(true);
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [settings, setSettings] = useState<AppSettings>({
    webhookUrl: "",
    clientLogos: {},
    clientResponsibles: {},
    whatsappEnabled: true,
    webhookEnabled: true,
    responsiblePhones: {}
  });
  const [schedules, setSchedules] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [usersVersion, setUsersVersion] = useState(0);
  const ticketMutationVersion = useRef(0);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [backups, setBackups] = useState<any[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);

  const currentCompanyId = useMemo(() => {
    return selectedCompanyId || userProfile?.companyId;
  }, [selectedCompanyId, userProfile?.companyId]);

  const normalize = (str?: string) => str?.trim().toLowerCase();
  
  // Test connection on mount
  useEffect(() => {
    supabase.from("companies").select("id").limit(1).then(({ error }) => {
      if (error) console.warn("Supabase connection test:", error.message);
      else console.log("Supabase connection OK");
    });
  }, []);

  // Refs to avoid stale closures in SLA monitor
  const ticketsRef = useRef<Ticket[]>([]);
  const settingsRef = useRef<AppSettings>(settings);

  useEffect(() => {
    ticketsRef.current = tickets;
  }, [tickets]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const searchResults = useMemo(() => {
    if (searchQuery.trim().length < 2) return [];
    const lowerQuery = searchQuery.toLowerCase();
    return tickets.filter(t => 
      (t.title || "").toLowerCase().includes(lowerQuery) ||
      (t.description || "").toLowerCase().includes(lowerQuery) ||
      (t.id || "").toLowerCase().includes(lowerQuery)
    ).slice(0, 8);
  }, [searchQuery, tickets]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(event.target as Node)) {
        setIsSearchOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const allClients = React.useMemo(() => {
    const custom = settings.customClients || [];
    if (custom.length > 0) return custom.sort();
    
    // Fallback específico para a itmanage caso o banco esteja vazio
    if (currentCompanyId === 'itmanage') {
      return ["Avançar", "Bixnet", "Brasilink", "Iplay", "Jrnet", "Meconnect", "Nexo", "Prosseguir"].sort();
    }
    
    return [];
  }, [settings.customClients, currentCompanyId]);

  const allCategories = React.useMemo(() => {
    const custom = settings.customCategories || [];
    if (custom.length > 0) return custom.sort();
    return [...CATEGORIES].sort();
  }, [settings.customCategories]);

  const checkSlaAndNotify = async () => {
    const currentTickets = ticketsRef.current;
    const currentSettings = settingsRef.current;

    // Get current time and date in Brasília (UTC-3)
    const now = new Date();
    const brasiliaDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(now);

    const brasiliaHour = parseInt(new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Sao_Paulo",
      hour: "numeric",
      hour12: false
    }).format(now));

    // Daily Backup Check (Admin/Super Admin)
    if ((userProfile?.role === "superadmin" || userProfile?.role === "admin") && brasiliaHour >= 9 && currentCompanyId) {
      const checkBackup = async () => {
        try {
          const backupId = `${brasiliaDate}_${currentCompanyId}`;
          const { data } = await supabase.from("backups").select("id").eq("id", backupId).single();
          if (!data) {
            console.log(`[BACKUP] Iniciando backup automático da empresa ${currentCompanyId} do dia ${brasiliaDate}`);
            handleCreateBackup();
          }
        } catch (e) {
          console.error("[BACKUP] Error checking for daily backup:", e);
        }
      };
      checkBackup();
    }

    // Only run if it's 09:00 Brasília time or later, and hasn't run today
    // We also check if the user is an admin because only admins can update the global settings
    if (!currentCompanyId) return;
    if (userProfile?.role !== 'admin' && userProfile?.role !== 'superadmin') return;
    if (brasiliaHour < 9) return;
    if (currentSettings.lastSlaCheckDate === brasiliaDate) return;

    console.log(`[SLA MONITOR] Iniciando verificação diária de SLA às ${brasiliaHour}:00 (Brasília) do dia ${brasiliaDate}`);

    // Update lastSlaCheckDate immediately to avoid race conditions from multiple clients
    try {
      const { data: companyRow } = await supabase
        .from("companies")
        .select("settings")
        .eq("id", currentCompanyId)
        .single();
      const updatedSettings = { ...(companyRow?.settings || {}), lastSlaCheckDate: brasiliaDate };
      const { error } = await supabase
        .from("companies")
        .update({ settings: updatedSettings })
        .eq("id", currentCompanyId);
      if (error) throw error;
    } catch (error) {
      console.error("Erro ao atualizar data da última verificação de SLA:", error);
      return;
    }

    for (const ticket of currentTickets) {
      if (ticket.status === "Resolvido") continue;

      // Skip if client has SLA notifications disabled
      if (currentSettings.disabledSlaClients?.includes(ticket.client)) {
        continue;
      }

      const slaStatus = getTicketSlaStatus(ticket);

      if (slaStatus === "expired") {
        // We notify if it hasn't been notified today in Brasília time
        const lastNotifiedAt = ticket.slaNotifiedAt;
        let lastNotifiedDate = null;
        
        if (lastNotifiedAt) {
          // Convert lastNotifiedAt (UTC) to Brasília date
          lastNotifiedDate = new Intl.DateTimeFormat("en-CA", {
            timeZone: "America/Sao_Paulo",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
          }).format(new Date(lastNotifiedAt));
        }

        if (lastNotifiedDate !== brasiliaDate) {
          console.log(`[SLA MONITOR] Enviando notificação para ticket ${ticket.id} (Cliente: ${ticket.client})`);

          try {
            // Envia WhatsApp
            const result = await sendWhatsAppNotification(ticket, currentSettings, "sla");
            
            if (result.success !== false) {
              // Marca como notificado
              await supabase
                .from("tickets")
                .update({ sla_notified: true, sla_notified_at: new Date().toISOString() })
                .eq("id", ticket.id);
            }

          } catch (error) {
            console.error("Erro ao enviar SLA:", error);
          }
        }
      }
    }
  };

  useEffect(() => {
    const interval = setInterval(() => {
      checkSlaAndNotify();
    }, 60000); // roda a cada 1 minuto

    return () => clearInterval(interval);
  }, []);

  // Auth initialization - Rely solely on onAuthStateChanged
  useEffect(() => {
    // Loading is handled by onAuthStateChanged
  }, []);

  const handleArchiveOldTickets = async () => {
    if (!currentCompanyId || (userProfile?.role !== "admin" && userProfile?.role !== "superadmin")) return;

    try {
      const thirtyDaysAgo = subDays(new Date(), 30).toISOString();
      const { error } = await supabase
        .from("tickets")
        .update({ archived: 1 })
        .eq("company_id", currentCompanyId)
        .eq("status", "Resolvido")
        .eq("archived", 0)
        .lt("updated_at", thirtyDaysAgo);

      if (error) console.error("Erro ao arquivar tickets:", error.message);
    } catch (error) {
      console.error("Erro ao arquivar tickets antigos:", error);
    }
  };

  useEffect(() => {
    if (userProfile?.role === "admin" || userProfile?.role === "superadmin") {
      handleArchiveOldTickets();
    }
  }, [userProfile]);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null);
  const [viewMode, setViewMode] = useState<"kanban" | "list">("kanban");
  const [statusFilter, setStatusFilter] = useState<TicketStatus | "Total" | "Aguardando" | "SLA Crítico">("Total");
  const [clientFilter, setClientFilter] = useState<ClientName | "Todos">("Todos");
  const [responsibleFilter, setResponsibleFilter] = useState<string>("Todos");
  const [categoryFilter, setCategoryFilter] = useState<string>("Todos");
  const [sortBy, setSortBy] = useState<"createdAt" | "updatedAt" | "priority">("updatedAt");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [itemsPerPage, setItemsPerPage] = useState<number>(15);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => typeof window !== 'undefined' ? window.innerWidth > 768 : true);
  const [zoom, setZoom] = useState(1);
  const [darkMode, setDarkMode] = useState(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('darkMode');
      if (saved !== null) return saved === 'true';
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return false;
  });

  // Listen for system theme changes if no manual preference is set
  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (e: MediaQueryListEvent) => {
      if (localStorage.getItem('darkMode') === null) {
        setDarkMode(e.matches);
      }
    };
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  // Searching for handleDeleteTicket and "Resolvidos" label
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Alt + N: New Ticket
      if (e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        if (
          userProfile?.role === "admin" ||
          userProfile?.role === "superadmin" ||
          userProfile?.role === "user" ||
          (userProfile?.role === "client" && userProfile?.associatedClient)
        ) {
          setSelectedTicket(null);
          setIsModalOpen(true);
        }
      }
      // Alt + B: Toggle Sidebar
      if (e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setIsSidebarOpen(prev => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [userProfile, setIsModalOpen, setSelectedTicket, setIsSidebarOpen]);

  // Supabase Auth Observer
  useEffect(() => {
    console.log("Setting up Supabase Auth observer...");

    const applyProfileRow = async (profileRow: any, companyRow?: any) => {
      const profile = mapProfile(profileRow);
      // Evita recriar objeto userProfile com mesmos dados (evita re-render desnecessário)
      setUserProfile(prev =>
        prev?.uid === profile.uid &&
        prev?.role === profile.role &&
        prev?.companyId === profile.companyId
          ? prev
          : profile
      );

      if (companyRow) {
        const mappedCompany = mapCompany(companyRow);
        setCompany(mappedCompany);
        const s = (mappedCompany.settings || {}) as Partial<AppSettings>;
        setSettings(prev => ({
          ...prev,
          ...s,
          whatsappClientsList: s.whatsappClientsList || [],
          whatsappResponsiblesList: s.whatsappResponsiblesList || [],
          clientLogos: s.clientLogos || {},
          clientResponsibles: s.clientResponsibles || {},
          customClients: s.customClients || [],
          customCategories: s.customCategories || [],
          disabledSlaClients: s.disabledSlaClients || [],
        }));
        setLoading(false);
        return;
      }

      if (profile.companyId) {
        const { data: fetchedCompanyRow } = await supabase
          .from("companies")
          .select("*")
          .eq("id", profile.companyId)
          .single();
        if (fetchedCompanyRow) {
          const mappedCompany = mapCompany(fetchedCompanyRow);
          setCompany(mappedCompany);
          const s = (mappedCompany.settings || {}) as Partial<AppSettings>;
          setSettings(prev => ({
            ...prev,
            ...s,
            whatsappClientsList: s.whatsappClientsList || [],
            whatsappResponsiblesList: s.whatsappResponsiblesList || [],
            clientLogos: s.clientLogos || {},
            clientResponsibles: s.clientResponsibles || {},
            customClients: s.customClients || [],
            customCategories: s.customCategories || [],
            disabledSlaClients: s.disabledSlaClients || [],
          }));
        }
      } else {
        setCompany(null);
      }

      setLoading(false);
    };

    const syncProfileWithServer = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) return null;

      const response = await fetch("/api/auth/sync-profile", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!response.ok) {
        let message = "Falha ao sincronizar perfil.";
        try {
          const payload = await response.json();
          if (payload?.message) message = payload.message;
        } catch {
          // Ignore malformed JSON and keep a generic fallback message.
        }
        throw new Error(message);
      }

      return response.json();
    };

    const loadProfile = async (authUser: any) => {
      try {
        const syncResult = await syncProfileWithServer();
        if (syncResult?.profile) {
          await applyProfileRow(syncResult.profile, syncResult.company);
          return;
        }
      } catch (syncError: any) {
        console.warn("Profile sync fallback:", syncError?.message || syncError);
      }

      const { data: profileRow, error } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", authUser.id)
        .single();

      if (profileRow) {
        await applyProfileRow(profileRow);
      } else if (error?.code === "PGRST116" || error?.code === "PGRST205" || error?.details?.includes("0 rows")) {
        // Perfil não existe — criar
        console.log("Perfil não existe, criando...");
        try {
          const defaultCompanyId = "itmanage";

          // Garantir empresa padrão
          const { data: existingCompany } = await supabase
            .from("companies")
            .select("id")
            .eq("id", defaultCompanyId)
            .single();

          if (!existingCompany) {
            await supabase.from("companies").insert({
              id: defaultCompanyId,
              name: "IT Manage",
              active: true,
              created_at: new Date().toISOString(),
              settings: { webhookUrl: "", customClients: [], customCategories: [] },
            });
          }

          const newProfile: UserProfile = {
            uid: authUser.id,
            companyId: defaultCompanyId,
            email: authUser.email || "",
            displayName:
              authUser.user_metadata?.full_name ||
              authUser.user_metadata?.name ||
              authUser.email?.split("@")[0] ||
              "Usuário",
            role:
              isBootstrapSuperadmin(authUser.email)
                ? "superadmin"
                : "pending",
          };

          await supabase.from("profiles").insert(profileToRow(newProfile));
          setUserProfile(newProfile);
          setLoading(false);
        } catch (e) {
          console.error("Erro ao criar perfil:", e);
          setAuthError("Erro ao criar perfil de usuário.");
          setLoading(false);
        }
      } else {
        setAuthError(`Erro ao carregar perfil: ${error?.message}`);
        setLoading(false);
      }
    };

    // Sessão inicial
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        setUser(session.user);
        setAuthError(null);
        loadProfile(session.user);
      } else {
        // Não exibir login se há tokens OAuth no redirect — onAuthStateChange vai processar
        const hasOAuthCallback =
          window.location.hash.includes("access_token") ||
          window.location.search.includes("code=");
        if (!hasOAuthCallback) {
          setLoading(false);
        }
      }
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, session) => {
        if (session?.user) {
          setUser(session.user);
          setAuthError(null);
          // TOKEN_REFRESHED só renova o token — não recarrega perfil nem
          // reinicia as subscriptions para evitar o "reload" constante da tela
          if (event !== "TOKEN_REFRESHED") {
            loadProfile(session.user);
          }
        } else {
          setUser(null);
          setUserProfile(null);
          setCompany(null);
          setAuthError(null);
          setLoading(false);
        }
      }
    );

    return () => subscription.unsubscribe();
  }, []);

  // Set default tab for clients
  useEffect(() => {
    if (userProfile?.role === "client" && userProfile.associatedClient && userProfile.associatedClient !== "Todos") {
      setActiveTab(userProfile.associatedClient as ClientName);
    }
    if (userProfile?.companyId) {
      if (userProfile.role !== 'superadmin') {
        setSelectedCompanyId(userProfile.companyId);
      } else if (!selectedCompanyId) {
        setSelectedCompanyId(userProfile.companyId);
      }
    }
  }, [userProfile, selectedCompanyId]);

  // Real-time Data Fetching (Supabase)
  useEffect(() => {
    if (!user || !userProfile) return;
    if (userProfile.role !== "superadmin" && !currentCompanyId) return;

    const companyId = currentCompanyId || userProfile.companyId;
    const channels: ReturnType<typeof supabase.channel>[] = [];
    let disposed = false;
    let ticketRequest = 0;

    // ── Tickets ──────────────────────────────────────────
    const fetchTickets = async () => {
      const request = ++ticketRequest;
      const mutationVersion = ticketMutationVersion.current;
      let q = supabase.from("tickets").select("*").order("created_at", { ascending: false });
      if (userProfile.role !== "superadmin" || selectedCompanyId) {
        q = q.eq("company_id", companyId);
      }
      if (userProfile.role === "client" && userProfile.associatedClient && userProfile.associatedClient !== "Todos") {
        q = q.eq("client", userProfile.associatedClient);
      }
      const { data, error } = await q;
      if (!disposed && !error && request === ticketRequest && mutationVersion === ticketMutationVersion.current) {
        setTickets((data || []).map(mapTicket));
      }
    };

    fetchTickets();

    const ticketsChannel = supabase
      .channel(`tickets:${companyId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "tickets" }, fetchTickets)
      .subscribe();
    channels.push(ticketsChannel);

    // ── Company / Settings ───────────────────────────────
    const fetchCompany = async () => {
      if (!companyId) return;
      const { data } = await supabase.from("companies").select("*").eq("id", companyId).single();
      if (data) {
        const mapped = mapCompany(data);
        setCompany(mapped);
        const s = (mapped.settings || {}) as Partial<AppSettings>;
        setSettings(prev => ({
          ...prev,
          ...s,
          whatsappClientsList: s.whatsappClientsList || [],
          whatsappResponsiblesList: s.whatsappResponsiblesList || [],
          clientLogos: s.clientLogos || {},
          clientResponsibles: s.clientResponsibles || {},
          customClients: s.customClients || [],
          customCategories: s.customCategories || [],
          disabledSlaClients: s.disabledSlaClients || [],
        }));
      }
    };

    fetchCompany();

    if (companyId) {
      const companyChannel = supabase
        .channel(`company:${companyId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "companies", filter: `id=eq.${companyId}` }, fetchCompany)
        .subscribe();
      channels.push(companyChannel);
    }

    // ── Schedules ────────────────────────────────────────
    const fetchSchedules = async () => {
      let q = supabase.from("schedules").select("*").order("date", { ascending: true });
      if (userProfile.role !== "superadmin" || selectedCompanyId) {
        q = q.eq("company_id", companyId);
      }
      const { data } = await q;
      setSchedules((data || []).map(mapSchedule));
    };

    fetchSchedules();

    const schedulesChannel = supabase
      .channel(`schedules:${companyId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "schedules" }, fetchSchedules)
      .subscribe();
    channels.push(schedulesChannel);

    // ── Users (admin only) ───────────────────────────────
    if (userProfile.role === "admin" || userProfile.role === "superadmin") {
      const fetchUsers = async () => {
        const { data: { session } } = await supabase.auth.getSession();
        const token = session?.access_token;
        if (!token) return;
        const url = companyId ? `/api/admin/list-users?companyId=${encodeURIComponent(companyId)}` : "/api/admin/list-users";
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (response.ok) {
          const data = await response.json();
          setUsers(data.map(mapProfile));
        }
      };

      fetchUsers();

      const usersChannel = supabase
        .channel(`profiles:${companyId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, fetchUsers)
        .subscribe();
      channels.push(usersChannel);
    }

    // ── Companies + Backups (superadmin) ─────────────────
    if (userProfile.role === "superadmin") {
      const fetchCompanies = async () => {
        const { data } = await supabase.from("companies").select("*");
        setCompanies((data || []).map(mapCompany));
      };
      fetchCompanies();

      const companiesChannel = supabase
        .channel("companies:all")
        .on("postgres_changes", { event: "*", schema: "public", table: "companies" }, fetchCompanies)
        .subscribe();
      channels.push(companiesChannel);
    }

    if (userProfile.role === "superadmin" || userProfile.role === "admin") {
      const fetchBackups = async () => {
        let q = supabase.from("backups").select("*").order("timestamp", { ascending: false });
        if (userProfile.role === "admin" && currentCompanyId) {
          q = q.eq("company_id", currentCompanyId);
        }
        const { data } = await q;
        setBackups(data || []);
      };
      fetchBackups();

      const backupsChannel = supabase
        .channel(`backups:${companyId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "backups" }, fetchBackups)
        .subscribe();
      channels.push(backupsChannel);
    }

    return () => {
      disposed = true;
      channels.forEach(ch => supabase.removeChannel(ch));
    };
  }, [user, userProfile, showArchived, currentCompanyId, selectedCompanyId, usersVersion]);

  const greeting = React.useMemo(() => {
    const hour = new Date().getHours();
    if (hour < 12) return "Bom dia";
    if (hour < 18) return "Boa tarde";
    return "Boa noite";
  }, []);

  const isOnDuty = React.useMemo(() => {
    if (!userProfile || !schedules.length) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    return schedules.some(s => {
      if (s.analyst !== userProfile.displayName && s.analyst !== userProfile.email) return false;
      
      const startDate = new Date(s.date);
      startDate.setHours(0, 0, 0, 0);
      
      if (s.endDate) {
        const endDate = new Date(s.endDate);
        endDate.setHours(23, 59, 59, 999);
        return today >= startDate && today <= endDate;
      }
      
      return today.getTime() === startDate.getTime();
    });
  }, [userProfile, schedules]);

  const formattedDate = new Intl.DateTimeFormat('pt-BR', { 
    weekday: 'long', 
    day: 'numeric', 
    month: 'long' 
  }).format(new Date());

  useEffect(() => {
    if (darkMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    localStorage.setItem('darkMode', darkMode.toString());
  }, [darkMode]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError("");
    setLoading(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: loginEmail.trim(),
        password: loginPassword.trim(),
      });
      if (error) throw error;
      toast.success("Login realizado com sucesso!");
    } catch (error: any) {
      console.error("Login error:", error);
      if (error.message?.includes("Invalid login credentials")) {
        setLoginError("E-mail ou senha incorretos.");
      } else if (error.message?.includes("Email not confirmed")) {
        setLoginError("E-mail não confirmado. Verifique sua caixa de entrada.");
      } else {
        setLoginError("Erro ao realizar login. Tente novamente.");
      }
      setLoading(false);
    }
  };

  const handleForgotPassword = async () => {
    if (!loginEmail) {
      setLoginError("Por favor, digite seu e-mail primeiro.");
      return;
    }
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(loginEmail.trim());
      if (error) throw error;
      toast.success("E-mail de recuperação enviado!");
      setLoginError("");
    } catch (error: any) {
      console.error("Reset password error:", error);
      setLoginError("Erro ao enviar e-mail de recuperação.");
    }
  };

  const handleGoogleLogin = async () => {
    setLoginError("");
    setLoading(true);
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: window.location.origin },
      });
      if (error) throw error;
    } catch (error: any) {
      console.error("Google login error:", error);
      setLoginError(`Erro ao realizar login com Google: ${error.message || "Erro desconhecido"}`);
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await supabase.auth.signOut();
      toast.success("Sessão encerrada");
    } catch (error) {
      console.error("Logout error:", error);
    }
  };

  const handleDeleteCompany = async (id: string) => {
    if (userProfile?.role !== "superadmin") return;
    if (id === "itmanage") {
      toast.error("A empresa principal não pode ser excluída.");
      return;
    }
    try {
      const { error } = await supabase.from("companies").delete().eq("id", id);
      if (error) throw error;
      toast.success("Empresa excluída com sucesso!");
    } catch (error: any) {
      console.error("Erro ao excluir empresa:", error);
      toast.error("Erro ao excluir empresa: " + error.message);
    }
  };

  const handleCreateBackup = async () => {
    if (!currentCompanyId || (userProfile?.role !== "superadmin" && userProfile?.role !== "admin")) return;
    const toastId = toast.loading("Criando backup da empresa...");
    try {
      const now = new Date();
      const brasiliaDate = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Sao_Paulo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(now);

      const companyId = currentCompanyId;
      const backupId = `${brasiliaDate}_${companyId}`;

      const [{ data: ticketsData }, { data: usersData }, { data: schedulesData }, { data: companyData }] =
        await Promise.all([
          supabase.from("tickets").select("*").eq("company_id", companyId),
          supabase.from("profiles").select("*").eq("company_id", companyId),
          supabase.from("schedules").select("*").eq("company_id", companyId),
          supabase.from("companies").select("*").eq("id", companyId).single(),
        ]);

      await supabase.from("backups").upsert({
        id: backupId,
        company_id: companyId,
        timestamp: now.toISOString(),
        date: brasiliaDate,
        tickets: ticketsData || [],
        users: usersData || [],
        schedules: schedulesData || [],
        company: companyData || null,
      });

      // Limpar backups antigos (manter os 7 mais recentes)
      const { data: allBackups } = await supabase
        .from("backups")
        .select("id, timestamp")
        .eq("company_id", companyId)
        .order("timestamp", { ascending: true });

      if (allBackups && allBackups.length > 7) {
        const toDelete = allBackups.slice(0, allBackups.length - 7).map(b => b.id);
        await supabase.from("backups").delete().in("id", toDelete);
      }

      toast.success("Backup da empresa criado com sucesso!", { id: toastId });
    } catch (error) {
      console.error("Backup error:", error);
      toast.error("Erro ao criar backup", { id: toastId });
    }
  };

  const handleRestoreBackup = async (backupId: string) => {
    if (!currentCompanyId || (userProfile?.role !== "superadmin" && userProfile?.role !== "admin")) return;

    const toastId = toast.loading("Restaurando backup da empresa...");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;

      const response = await fetch("/api/admin/restore-backup", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ backupId }),
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.message || "Erro ao restaurar backup");
      }

      toast.success("Empresa restaurada com sucesso! Recarregando...", { id: toastId });
      setTimeout(() => window.location.reload(), 2000);
    } catch (error: any) {
      console.error("Restore error:", error);
      toast.error("Erro ao restaurar backup: " + error.message, { id: toastId });
    }
  };

  const handleUpdateSettings = async (updates: Partial<AppSettings>) => {
    if (!currentCompanyId) return;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;

      // Envia apenas os campos que mudaram (updates), não o estado completo.
      // Isso evita sobrescrever no banco campos que o usuário ainda não salvou.
      const response = await fetch("/api/admin/update-settings", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          companyId: currentCompanyId,
          updates,
        }),
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.message || "Erro ao salvar configurações");
      }

      setSettings(prev => ({ ...prev, ...updates }));
      toast.success("Configurações salvas!");
    } catch (error: any) {
      console.error("Erro ao salvar configurações:", error);
      toast.error("Erro ao salvar configurações: " + error.message);
    }
  };

  const handleRenameClient = async (oldName: string, newName: string) => {
    if (!currentCompanyId) throw new Error("Selecione uma empresa.");
    const companyId = currentCompanyId;
    const { data: { session } } = await supabase.auth.getSession();
    const response = await fetch("/api/admin/rename-client", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token}` },
      body: JSON.stringify({ companyId, oldName, newName }),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.message || "Erro ao renomear cliente.");
    }
    const { settings: updatedSettings } = await response.json();
    ticketMutationVersion.current += 1;
    setSettings(updatedSettings);
    setCompany(prev => prev?.id === companyId ? { ...prev, settings: updatedSettings } : prev);
    setCompanies(prev => prev.map(company => company.id === companyId ? { ...company, settings: updatedSettings } : company));
    setTickets(prev => prev.map(ticket => ticket.companyId === companyId && ticket.client === oldName
      ? { ...ticket, client: newName } : ticket));
    setSelectedTicket(prev => prev?.companyId === companyId && prev.client === oldName ? { ...prev, client: newName } : prev);
    setUsers(prev => prev.map(profile => profile.companyId === companyId && profile.associatedClient === oldName
      ? { ...profile, associatedClient: newName } : profile));
    setActiveTab(prev => prev === oldName ? newName : prev);
    setClientFilter(prev => prev === oldName ? newName : prev);
    setUsersVersion(version => version + 1);
  };

  const handleCreateUser = async (userData: any) => {
    if (!currentCompanyId) return;
    const { email, password, ...profile } = userData;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;

      const response = await fetch("/api/admin/create-user", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          email,
          password,
          displayName: profile.displayName,
          role: profile.role || "pending",
          companyId: profile.companyId || currentCompanyId,
          associatedClient: profile.associatedClient?.trim() || null,
        }),
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.message || "Erro ao criar usuário");
      }

      toast.success("Usuário criado com sucesso!");
      setUsersVersion(v => v + 1);
    } catch (error: any) {
      console.error("Erro ao criar usuário:", error);
      toast.error("Erro ao criar usuário: " + error.message);
    }
  };

  const handleUpdateUser = async (uid: string, data: Partial<UserProfile>) => {
    try {
      const updateData = { ...data };
      if (updateData.associatedClient) {
        updateData.associatedClient = updateData.associatedClient.trim();
      }

      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;

      const response = await fetch(`/api/admin/update-user/${uid}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          displayName: updateData.displayName,
          role: updateData.role,
          associatedClient: updateData.associatedClient ?? null,
          companyId: updateData.companyId,
        }),
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.message || "Erro ao atualizar usuário");
      }

      toast.success("Usuário atualizado com sucesso!");
      setUsersVersion(v => v + 1);
    } catch (error: any) {
      console.error("Erro ao atualizar usuário:", error);
      toast.error("Erro ao atualizar usuário: " + error.message);
    }
  };

  const handleDeleteUser = async (uid: string) => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;

      const response = await fetch(`/api/admin/delete-user/${uid}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.message || "Erro ao excluir usuário");
      }

      toast.success("Usuário removido do sistema!");
      setUsersVersion(v => v + 1);
    } catch (error: any) {
      console.error("Erro ao excluir usuário:", error);
      toast.error("Erro ao excluir usuário: " + error.message);
    }
  };

  const handleCreateTicket = async (ticketData: Partial<Ticket>) => {
    if (!currentCompanyId) return;
    try {
      const now = new Date().toISOString();
      const companyId = currentCompanyId;
      
      const { data: ticketId, error: rpcError } = await supabase.rpc("get_next_ticket_id", {
        p_company_id: companyId,
      });
      if (rpcError) throw rpcError;
      
      const formattedData: any = {
        ...ticketData,
        id: ticketId,
        companyId,
        status: "Aberto",
        title: ticketData.title?.toUpperCase(),
        client:
          userProfile?.role === "client" && userProfile.associatedClient !== "Todos"
            ? userProfile.associatedClient
            : ticketData.client?.trim(),
        createdAt: now,
        updatedAt: now,
        updates: [],
        archived: 0,
        slaNotified: false,
        slaNotifiedAt: null,
        history: [{
          action: "Criação",
          user: userProfile?.displayName || userProfile?.email || "Sistema",
          timestamp: now,
          details: `Chamado #${ticketId} criado no sistema`
        }]
      };

      if (ticketData.status === "Em Andamento") {
        formattedData.inProgressSince = now;
      }

      const ticketRow = ticketToRow(formattedData);
      let { data: savedRow, error: insertError } = await supabase.from("tickets").insert(ticketRow).select().single();
      if (hasMissingTicketColumnError(insertError, "in_progress_since")) {
        ({ data: savedRow, error: insertError } = await supabase
          .from("tickets")
          .insert(removeUnsupportedTicketColumns(ticketRow)).select().single());
      }
      if (insertError) throw insertError;
      ticketMutationVersion.current += 1;
      const savedTicket = mapTicket(savedRow);
      setTickets(prev => [savedTicket, ...prev.filter(ticket => ticket.id !== savedTicket.id)]);
      setCurrentPage(1);

      // Enviar notificações em segundo plano
      sendWebhook(formattedData as Ticket, settings, "create").catch(console.error);
      sendWhatsAppNotification(formattedData as Ticket, settings, "create").then(waResult => {
        if (waResult && !waResult.success) {
          toast.error("Chamado criado, mas falha no WhatsApp: " + waResult.error);
        }
      }).catch(console.error);

      setIsModalOpen(false);
      toast.success("Chamado criado com sucesso!");
    } catch (error: any) {
      console.error("Erro ao criar chamado:", error);
      toast.error("Erro ao criar chamado: " + error.message);
    }
  };

  const handleUpdateTicket = async (ticketId: string, updates: Partial<Ticket>) => {
    try {
      const originalTicket = tickets.find(t => t.id === ticketId);

      if (
        userProfile?.role === "client" &&
        userProfile.associatedClient !== "Todos" &&
        normalize(originalTicket?.client) !== normalize(userProfile.associatedClient)
      ) {
        toast.error("Você não tem permissão para editar este ticket");
        return;
      }

      if (userProfile?.role === "client") {
        const allowedFields = ["title", "description", "updates", "attachments", "status", "category", "client", "sla", "priority", "responsible", "totalHours", "isImportant"];

        Object.keys(updates).forEach(key => {
          if (!allowedFields.includes(key)) {
            delete updates[key as keyof Ticket];
          }
        });
      }

      const author = userProfile?.displayName || userProfile?.email || "Sistema";
      const now = new Date().toISOString();
      
      const formattedUpdates: any = {
        ...updates,
        updatedAt: now
      };
      
      if (formattedUpdates.client == null) {
        delete formattedUpdates.client;
      } else {
        formattedUpdates.client = formattedUpdates.client.trim();
      }
      
      if (updates.title) {
        formattedUpdates.title = updates.title.toUpperCase();
      }

      // Find original ticket to track changes
      const historyEntries: any[] = [];

      if (originalTicket) {
        const fieldLabels: Record<string, string> = {
          status: 'Status',
          priority: 'Prioridade',
          responsible: 'Responsável',
          category: 'Categoria',
          title: 'Título',
          description: 'Descrição'
        };

        const trackableFields: (keyof Ticket)[] = ['status', 'priority', 'responsible', 'category', 'title', 'description'];
        trackableFields.forEach(field => {
          if (updates[field] !== undefined && updates[field] !== originalTicket[field]) {
            historyEntries.push({
              action: `Alteração de ${fieldLabels[field] || field}`,
              user: author,
              timestamp: now,
              details: `De "${originalTicket[field] || 'N/A'}" para "${updates[field]}"`
            });
          }
        });

        // Automatic time tracking logic
        const oldStatus = originalTicket.status;
        const newStatus = updates.status;

        if (newStatus && newStatus !== oldStatus) {
          if (newStatus === "Em Andamento") {
            // Started working
            formattedUpdates.inProgressSince = now;
          } else if (oldStatus === "Em Andamento" && originalTicket.inProgressSince) {
            // Stopped working
            const startTime = new Date(originalTicket.inProgressSince).getTime();
            const endTime = new Date(now).getTime();
            const elapsedHours = (endTime - startTime) / (1000 * 60 * 60);
            
            const currentTotal = updates.totalHours !== undefined ? updates.totalHours : (originalTicket.totalHours || 0);
            formattedUpdates.totalHours = currentTotal + elapsedHours;
            formattedUpdates.inProgressSince = null; // Clear it
          }
        }

        if (
          newStatus === "Aberto" ||
          newStatus === "Em Andamento"
        ) {
          formattedUpdates.slaNotified = false;
          formattedUpdates.slaNotifiedAt = null;
        }
      }

      const finalHistory = [...(originalTicket?.history || []), ...historyEntries];

      const ticketRow = ticketToRow({ ...formattedUpdates, history: finalHistory });
      let { data: savedRow, error: updateError } = await supabase
        .from("tickets")
        .update(ticketRow)
        .eq("id", ticketId).select().single();
      if (hasMissingTicketColumnError(updateError, "in_progress_since")) {
        ({ data: savedRow, error: updateError } = await supabase
          .from("tickets")
          .update(removeUnsupportedTicketColumns(ticketRow))
          .eq("id", ticketId).select().single());
      }
      if (updateError) throw updateError;
      ticketMutationVersion.current += 1;
      const savedTicket = mapTicket(savedRow);
      setTickets(prev => prev.map(ticket => ticket.id === ticketId ? savedTicket : ticket));
      
      if (selectedTicket?.id === ticketId) {
        setSelectedTicket(savedTicket);
      }

      const finalTicket = { ...originalTicket, ...formattedUpdates } as Ticket;
      
      // Enviar notificações em segundo plano para não travar a UI
      const isSlaUpdate = Object.keys(updates).every(key => ['sla', 'slaNotified', 'slaNotifiedAt'].includes(key));

      if (settings.whatsappEnabled !== false && !isSlaUpdate) {
        const isStatusChange = updates.status !== undefined && updates.status !== originalTicket?.status;
        const isCommentAdded = updates.updates !== undefined && (updates.updates.length > (originalTicket?.updates?.length || 0));
        
        let whatsappType: 'status' | 'comment' | 'update' = "update";
        if (isStatusChange) whatsappType = "status";
        else if (isCommentAdded) whatsappType = "comment";

        sendWhatsAppNotification(finalTicket, settings, whatsappType).then(waResult => {
          if (waResult && !waResult.success) {
            toast.error("WhatsApp: " + waResult.error);
          }
        }).catch(console.error);
      }

      if (settings.webhookEnabled !== false && settings.webhookUrl && !isSlaUpdate) {
        const isStatusChange = updates.status !== undefined && updates.status !== originalTicket?.status;
        const webhookType = isStatusChange ? "action" : "update";
        sendWebhook(finalTicket, settings, webhookType).catch(console.error);
      }
      
      toast.success("Chamado atualizado!");
    } catch (error: any) {
      console.error("Erro ao atualizar chamado:", error);
      toast.error("Erro ao atualizar chamado: " + error.message);
    }
  };

  const handleDeleteTicket = async (ticketId: string) => {
    try {
      const { error } = await supabase.from("tickets").delete().eq("id", ticketId);
      if (error) throw error;
      toast.success("Chamado excluído com sucesso!");
      ticketMutationVersion.current += 1;
      setTickets(prev => prev.filter(ticket => ticket.id !== ticketId));
      setIsModalOpen(false);
    } catch (error: any) {
      console.error("Erro ao excluir chamado:", error);
      toast.error("Erro ao excluir chamado: " + error.message);
    }
  };

  const handleCreateCompany = async (companyData: Partial<Company>) => {
    if (userProfile?.role !== "superadmin") return;
    try {
      const id = companyData.id?.toLowerCase().replace(/\s+/g, "-") || "";
      const { error } = await supabase.from("companies").insert({
        ...companyData,
        id,
        created_at: new Date().toISOString(),
        active: true,
        settings: { webhookUrl: "", nextTicketId: 2000 },
      });
      if (error) throw error;
      toast.success("Empresa criada com sucesso!");
    } catch (error: any) {
      console.error("Erro ao criar empresa:", error);
      toast.error("Erro ao criar empresa: " + error.message);
    }
  };

  const handleUpdateCompany = async (id: string, data: Partial<Company>) => {
    if (userProfile?.role !== "superadmin") return;
    try {
      const { error } = await supabase.from("companies").upsert({ id, ...data });
      if (error) throw error;
      toast.success("Empresa atualizada com sucesso!");
    } catch (error: any) {
      console.error("Erro ao atualizar empresa:", error);
      toast.error("Erro ao atualizar empresa: " + error.message);
    }
  };

  const handleMigrateData = async () => {
    // Função de migração do Firebase era one-time; no Supabase não é necessária
    toast.success("Dados já migrados para o Supabase.");
  };

  const handleCreateSchedule = async (scheduleData: any) => {
    if (!currentCompanyId) return;
    try {
      const id = Math.random().toString(36).substring(2, 15);
      const { error } = await supabase.from("schedules").insert({
        id,
        company_id: currentCompanyId,
        analyst: scheduleData.analyst,
        date: scheduleData.date,
        end_date: scheduleData.endDate || null,
        shift: scheduleData.shift,
      });
      if (error) throw error;
      toast.success("Agenda salva!");
    } catch (error: any) {
      console.error("Erro ao criar agenda:", error);
      toast.error("Erro ao criar agenda: " + error.message);
    }
  };

  const handleDeleteSchedule = async (id: string) => {
    try {
      const { error } = await supabase.from("schedules").delete().eq("id", id);
      if (error) throw error;
      toast.success("Agenda removida!");
    } catch (error: any) {
      console.error("Erro ao remover agenda:", error);
      toast.error("Erro ao remover agenda: " + error.message);
    }
  };

  const ticketsByTab = React.useMemo(() => {
    if (activeTab === "reports" || activeTab === "settings" || activeTab === "schedule") return [];
    
    let baseTickets = tickets;
    
    // Role-based filtering
    if (userProfile?.role === "client") {
      const clientName = userProfile.associatedClient;
      if (clientName && clientName !== "Todos") {
        baseTickets = baseTickets.filter(
          t => normalize(t.client) === normalize(clientName)
        );
      }
    }
    
    if (activeTab === "dashboard") return baseTickets;
    
    return baseTickets.filter(t => t.client?.trim() === activeTab?.trim());
  }, [tickets, activeTab, userProfile]);

  const filteredTickets = React.useMemo(() => {
    const filtered = ticketsByTab.filter(t => {
      // Filter by archived status
      if (showArchived) {
        if (!t.archived) return false;
      } else {
        if (t.archived) return false;
      }

      const matchesStatus = statusFilter === "Total" 
        ? true 
        : statusFilter === "Aguardando" 
          ? (t.status === "Aguardando Cliente" || t.status === "Aguardando Terceiros")
          : statusFilter === "SLA Crítico"
            ? (t.status !== "Resolvido" && getTicketSlaStatus(t) === "expired")
            : t.status === statusFilter;
      
      const matchesClient = clientFilter === "Todos" ? true : t.client?.trim() === clientFilter?.trim();
      const matchesResponsible = responsibleFilter === "Todos" ? true : t.responsible === responsibleFilter;
      const matchesCategory = categoryFilter === "Todos" ? true : t.category === categoryFilter;
      
      // Search filter
      const matchesSearch = searchQuery.trim().length < 2 ? true : (
        (t.title || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
        (t.description || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
        (t.id || "").toLowerCase().includes(searchQuery.toLowerCase())
      );
      
      if (!matchesStatus || !matchesClient || !matchesResponsible || !matchesCategory || !matchesSearch) return false;

      // Special filter for Resolvido: only last 2 days in dashboard
      if (statusFilter === "Resolvido" && activeTab === "dashboard") {
        const date = getFirestoreDate(t.updatedAt || t.createdAt);
        if (!date) return false;
        const twoDaysAgo = subDays(new Date(), 2);
        if (date < twoDaysAgo) return false;
      }

      return true;
    });

    return filtered.sort((a, b) => {
      // Prioritize important tickets
      if (a.isImportant && !b.isImportant) return -1;
      if (!a.isImportant && b.isImportant) return 1;

      let comparison = 0;
      if (sortBy === "priority") {
        const priorityOrder = { "Urgente": 4, "Alta": 3, "Média": 2, "Baixa": 1 };
        comparison = (priorityOrder[a.priority || "Baixa"] || 0) - (priorityOrder[b.priority || "Baixa"] || 0);
      } else {
        const dateA = new Date(a[sortBy] || 0).getTime();
        const dateB = new Date(b[sortBy] || 0).getTime();
        comparison = dateA - dateB;
      }
      return sortOrder === "asc" ? comparison : -comparison;
    });
  }, [ticketsByTab, statusFilter, clientFilter, responsibleFilter, categoryFilter, sortBy, sortOrder, activeTab, showArchived, searchQuery]);

  const paginatedTickets = filteredTickets.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);
  const totalPages = Math.ceil(filteredTickets.length / itemsPerPage);

  const visibleClients = React.useMemo(() => {
    if (userProfile?.role === "client") {
      return userProfile.associatedClient && userProfile.associatedClient !== "Todos" 
        ? [userProfile.associatedClient] 
        : allClients;
    }
    return allClients;
  }, [userProfile, allClients]);

  if (loading) {
    return (
      <div className={`flex items-center justify-center h-screen bg-zinc-50 dark:bg-zinc-950 ${darkMode ? 'dark' : ''}`}>
        <div className="w-12 h-12 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className={`min-h-screen bg-zinc-50 dark:bg-zinc-950 flex items-center justify-center p-4 ${darkMode ? 'dark' : ''}`}>
        <Toaster position="top-right" />
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-md bg-white dark:bg-zinc-900 rounded-[2.5rem] shadow-2xl shadow-blue-100/50 dark:shadow-none p-8 md:p-12 border border-zinc-100 dark:border-zinc-800"
        >
          <div className="text-center mb-10">
            <div className="w-20 h-20 bg-blue-600 rounded-3xl flex items-center justify-center mx-auto mb-6 shadow-xl shadow-blue-200 dark:shadow-none rotate-3">
              <Layout className="w-10 h-10 text-white" />
            </div>
            <h1 className="text-3xl font-black text-zinc-900 dark:text-white tracking-tight mb-2">IT TICKET</h1>
            <p className="text-zinc-500 dark:text-zinc-400 font-medium">Gestão Inteligente de Chamados</p>
          </div>

          <form onSubmit={handleLogin} className="space-y-6">
            <div className="space-y-2">
              <label className="text-xs font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-widest px-1">E-mail</label>
              <div className="relative group">
                <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-zinc-400 group-focus-within:text-blue-500 transition-colors" />
                <input 
                  type="email" 
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  required
                  autoComplete="email"
                  autoCapitalize="none"
                  placeholder="seu@email.com"
                  className="w-full bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-2xl pl-12 pr-4 py-4 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all font-medium dark:text-white"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-widest px-1">Senha</label>
              <div className="relative group">
                <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-zinc-400 group-focus-within:text-blue-500 transition-colors" />
                <input 
                  type="password" 
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  placeholder="••••••••"
                  className="w-full bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-2xl pl-12 pr-4 py-4 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all font-medium dark:text-white"
                />
              </div>
            </div>

            <AnimatePresence mode="wait">
              {loginError && (
                <motion.div 
                  initial={{ opacity: 0, height: 0, y: -10 }}
                  animate={{ opacity: 1, height: "auto", y: 0 }}
                  exit={{ opacity: 0, height: 0, y: -10 }}
                  className="bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-900/50 text-red-600 dark:text-red-400 p-4 rounded-2xl text-sm font-bold flex items-start gap-3 shadow-sm"
                >
                  <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
                  <span>{loginError}</span>
                </motion.div>
              )}
            </AnimatePresence>

            <div className="space-y-4">
              <motion.button 
                whileHover={{ scale: 1.01 }}
                whileTap={{ scale: 0.98 }}
                type="submit"
                disabled={loading}
                className="w-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white font-bold py-5 rounded-2xl transition-all shadow-xl shadow-blue-500/20 flex items-center justify-center gap-3 group disabled:opacity-70 disabled:cursor-not-allowed"
              >
                {loading ? (
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <>
                    Entrar no Sistema
                    <ChevronRight className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
                  </>
                )}
              </motion.button>

              <div className="text-center">
                <button 
                  type="button"
                  onClick={handleForgotPassword}
                  className="text-xs font-bold text-zinc-400 hover:text-blue-600 dark:text-zinc-500 dark:hover:text-blue-400 uppercase tracking-widest transition-colors"
                >
                  Esqueci minha senha?
                </button>
              </div>
            </div>

            <div className="relative py-4">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-zinc-100 dark:border-zinc-800"></div>
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-white dark:bg-zinc-900 px-2 text-zinc-400 font-bold">Ou continue com</span>
              </div>
            </div>

            <button 
              type="button"
              onClick={handleGoogleLogin}
              className="w-full bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 font-bold py-4 rounded-2xl transition-all hover:bg-zinc-50 dark:hover:bg-zinc-700 flex items-center justify-center gap-3"
            >
              <svg className="w-5 h-5" viewBox="0 0 24 24">
                <path fill="currentColor" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                <path fill="currentColor" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                <path fill="currentColor" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/>
                <path fill="currentColor" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
              </svg>
              Google Login
            </button>
          </form>

          <div className="mt-8 text-center">
            <p className="text-xs text-zinc-400 dark:text-zinc-600 font-bold uppercase tracking-widest">
              Acesso Restrito à Equipe IT • Use o Google Login se o acesso por e-mail estiver desativado
            </p>
          </div>
        </motion.div>
      </div>
    );
  }

  if (authError) {
    return (
      <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white dark:bg-zinc-900 rounded-[2.5rem] shadow-2xl p-8 md:p-12 border border-zinc-100 dark:border-zinc-800 text-center">
          <div className="w-20 h-20 bg-red-100 dark:bg-red-900/20 rounded-3xl flex items-center justify-center mx-auto mb-6">
            <AlertCircle className="w-10 h-10 text-red-600 dark:text-red-400" />
          </div>
          <h1 className="text-2xl font-black text-zinc-900 dark:text-white tracking-tight mb-2">Erro de Autenticação</h1>
          <p className="text-zinc-500 dark:text-zinc-400 font-medium mb-8">{authError}</p>
          <button
            onClick={() => window.location.reload()}
            className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold px-6 py-4 rounded-2xl transition-all flex items-center justify-center gap-2 shadow-xl shadow-blue-200 dark:shadow-none"
          >
            <RotateCcw className="w-5 h-5" />
            Recarregar Página
          </button>
          <button
            onClick={() => supabase.auth.signOut()}
            className="w-full mt-4 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-900 dark:text-white font-bold py-4 rounded-2xl transition-all"
          >
            Sair da Conta
          </button>
        </div>
      </div>
    );
  }

  if (!userProfile) {
    return (
      <div className={`flex items-center justify-center h-screen bg-zinc-50 dark:bg-zinc-950 ${darkMode ? 'dark' : ''}`}>
        <div className="w-12 h-12 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  // Pending Authorization Screen
  const isPending = userProfile.role === 'pending' || !userProfile.role;
  const isClientWithoutClient = userProfile.role === 'client' && !userProfile.associatedClient;

  if (isPending || isClientWithoutClient) {
    return (
      <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 flex items-center justify-center p-4">
        <Toaster position="top-right" />
        <motion.div 
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="w-full max-w-md bg-white dark:bg-zinc-900 p-12 rounded-[40px] shadow-2xl border border-zinc-100 dark:border-zinc-800 text-center"
        >
          <div className="w-24 h-24 bg-amber-50 dark:bg-amber-900/20 text-amber-600 dark:text-amber-400 rounded-3xl flex items-center justify-center mx-auto mb-8">
            <AlertCircle className="w-12 h-12" />
          </div>
          <h2 className="text-2xl font-black text-zinc-900 dark:text-white tracking-tighter mb-4">Acesso Pendente</h2>
          <p className="text-zinc-500 dark:text-zinc-400 font-medium leading-relaxed mb-10">
            Seu Usuário ainda não foi liberado ao sistema.
          </p>
          <button 
            onClick={() => supabase.auth.signOut()}
            className="w-full bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-900 dark:text-white font-bold py-4 rounded-2xl transition-all"
          >
            Sair da Conta
          </button>
        </motion.div>
      </div>
    );
  }

  return (
    <ErrorBoundary>
      <div className={`h-screen overflow-hidden bg-zinc-50 dark:bg-zinc-950 flex font-sans selection:bg-blue-100 selection:text-blue-900`}>
        <Toaster position="top-right" />
      {/* Sidebar */}
      <AnimatePresence mode="wait">
        {isSidebarOpen && (
          <motion.aside 
            initial={{ x: -300, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: -300, opacity: 0 }}
            transition={{ type: "spring", damping: 25, stiffness: 200 }}
            className="fixed inset-y-0 left-0 z-40 w-72 bg-white dark:bg-zinc-900 border-r border-zinc-100 dark:border-zinc-800 lg:static lg:h-full shrink-0"
          >
            <div className="h-full flex flex-col p-6">
              <div className="flex items-center justify-between mb-10 px-2">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 bg-gradient-to-br from-blue-600 to-indigo-700 rounded-2xl flex items-center justify-center shadow-lg shadow-blue-500/20 rotate-3 group-hover:rotate-0 transition-transform duration-300">
                    <Layout className="w-6 h-6 text-white" />
                  </div>
                  <div>
                    <h1 className="text-xl font-black text-zinc-900 dark:text-white tracking-tighter leading-none">IT TICKET</h1>
                    <p className="text-[10px] font-bold text-blue-600 dark:text-blue-400 uppercase tracking-widest mt-1">Manage</p>
                  </div>
                </div>
                <button 
                  onClick={() => setIsSidebarOpen(false)}
                  className="p-2 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-xl lg:hidden"
                >
                  <X className="w-5 h-5 text-zinc-400" />
                </button>
              </div>

          <nav className="flex-1 space-y-1 overflow-y-auto pr-2 custom-scrollbar">
            <div className="mb-4">
              <p className="text-[10px] font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-widest mb-4 px-3">Principal</p>
              <button 
                onClick={() => setActiveTab("dashboard")}
                className={`w-full flex items-center gap-3 px-4 py-3.5 rounded-2xl transition-all duration-300 group relative ${
                  activeTab === "dashboard" 
                    ? "bg-blue-600 text-white shadow-lg shadow-blue-500/25" 
                    : "text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800/50"
                }`}
              >
                <LayoutDashboard className={`w-5 h-5 ${activeTab === "dashboard" ? "text-white" : "text-zinc-400 group-hover:text-zinc-600"}`} />
                <span className="font-bold text-sm">Dashboard</span>
                {activeTab === "dashboard" && (
                  <motion.div layoutId="sidebar-active" className="absolute left-0 w-1 h-6 bg-white rounded-r-full" />
                )}
              </button>
            </div>

            <div>
              <p className="text-[10px] font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-widest mb-4 px-3">Clientes</p>
              <div className="space-y-1">
                {visibleClients.map(client => (
                  <button 
                    key={client}
                    onClick={() => setActiveTab(client)}
                    className={`w-full flex items-center gap-3 px-4 py-3.5 rounded-2xl transition-all duration-300 group relative ${
                      activeTab === client 
                        ? "bg-blue-600 text-white shadow-lg shadow-blue-500/25" 
                        : "text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800/50"
                    }`}
                  >
                    <div className={`w-2 h-2 rounded-full transition-all duration-300 ${activeTab === client ? "bg-white scale-125" : "bg-zinc-300 dark:bg-zinc-700 group-hover:bg-blue-400"}`} />
                    <span className="font-bold text-sm truncate">{client}</span>
                    {activeTab === client && (
                      <motion.div layoutId="sidebar-active" className="absolute left-0 w-1 h-6 bg-white rounded-r-full" />
                    )}
                  </button>
                ))}
              </div>
            </div>

            {(userProfile?.role === "admin" || userProfile?.role === "user" || userProfile?.role === "superadmin") && (
              <div className="pt-6">
                <p className="text-[10px] font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-widest mb-4 px-3">Análise</p>
                <div className="space-y-1">
                  <button 
                    onClick={() => setActiveTab("reports")}
                    className={`w-full flex items-center gap-3 px-4 py-3.5 rounded-2xl transition-all duration-200 group ${activeTab === "reports" ? "bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400" : "text-zinc-500 hover:bg-zinc-50 dark:hover:bg-zinc-800/50"}`}
                  >
                    <BarChart3 className={`w-5 h-5 ${activeTab === "reports" ? "text-blue-600 dark:text-blue-400" : "text-zinc-400 group-hover:text-zinc-600"}`} />
                    <span className="font-bold text-sm">Relatórios</span>
                  </button>
                  <button 
                    onClick={() => setActiveTab("schedule")}
                    className={`w-full flex items-center gap-3 px-4 py-3.5 rounded-2xl transition-all duration-200 group ${activeTab === "schedule" ? "bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400" : "text-zinc-500 hover:bg-zinc-50 dark:hover:bg-zinc-800/50"}`}
                  >
                    <CalendarIcon className={`w-5 h-5 ${activeTab === "schedule" ? "text-blue-600 dark:text-blue-400" : "text-zinc-400 group-hover:text-zinc-600"}`} />
                    <span className="font-bold text-sm">Agenda</span>
                  </button>
                </div>
              </div>
            )}
          </nav>

          <div className="pt-6 mt-6 border-t border-zinc-100 dark:border-zinc-800 space-y-1">
            <button 
              onClick={handleLogout}
              className="w-full flex items-center gap-3 px-4 py-3.5 rounded-2xl text-red-500 hover:bg-red-50 dark:hover:bg-red-900/10 transition-all duration-200 group"
            >
              <LogOut className="w-5 h-5 text-red-400 group-hover:text-red-600" />
              <span className="font-bold text-sm">Sair</span>
            </button>
          </div>
        </div>
      </motion.aside>
      )}
      </AnimatePresence>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Header */}
        <header className="h-24 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-md border-b border-zinc-100 dark:border-zinc-800 flex items-center justify-between px-6 md:px-10 shrink-0 sticky top-0 z-30">
          <div className="flex items-center gap-6">
            <button 
              onClick={() => setIsSidebarOpen(!isSidebarOpen)}
              className="p-2.5 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-2xl transition-all text-zinc-500 dark:text-zinc-400 border border-zinc-100 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="hidden md:block">
              <h2 className="text-xl font-black text-zinc-900 dark:text-white tracking-tight flex items-center gap-2">
                {greeting}, {userProfile?.displayName?.split(' ')[0]}!
                {company?.name ? (
                  <div className="flex items-center gap-2">
                    <span className="ml-2 px-2 py-0.5 bg-blue-500 text-white text-[10px] font-black rounded-lg uppercase tracking-widest shadow-lg shadow-blue-500/20">
                      {selectedCompanyId ? company.name : "Visão Global"}
                    </span>
                {userProfile?.role === 'superadmin' && (
                  <select
                    value={selectedCompanyId || ""}
                    onChange={(e) => setSelectedCompanyId(e.target.value || null)}
                    className="ml-4 bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-lg px-2 py-0.5 text-[10px] font-bold text-zinc-600 dark:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 transition-all"
                  >
                    <option value="">Todas as Empresas</option>
                    {companies.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                )}
                  </div>
                ) : null}
                {isOnDuty && (
                  <span className="ml-2 px-2 py-0.5 bg-red-500 text-white text-[10px] font-black rounded-lg uppercase tracking-widest animate-pulse shadow-lg shadow-red-500/20">
                    Plantonista
                  </span>
                )}
                <span className="text-blue-600 animate-pulse">.</span>
              </h2>
              <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest">{formattedDate}</p>
            </div>
          </div>

          <div className="flex items-center gap-3 md:gap-6">
            <div className="hidden lg:flex items-center gap-2 bg-zinc-100/50 dark:bg-zinc-800/50 px-3 py-1.5 rounded-xl border border-zinc-200/50 dark:border-zinc-700/50">
              <button onClick={() => setZoom(prev => Math.max(0.7, prev - 0.1))} className="p-1 hover:bg-zinc-200 dark:hover:bg-zinc-700 rounded-lg transition-colors">
                <Search className="w-3.5 h-3.5 text-zinc-500" style={{ transform: 'scale(0.8)' }} />
              </button>
              <span className="text-[10px] font-black text-zinc-400 w-8 text-center">{Math.round(zoom * 100)}%</span>
              <button onClick={() => setZoom(prev => Math.min(1.3, prev + 0.1))} className="p-1 hover:bg-zinc-200 dark:hover:bg-zinc-700 rounded-lg transition-colors">
                <Plus className="w-3.5 h-3.5 text-zinc-500" />
              </button>
            </div>

            <div className="hidden lg:flex items-center gap-3 bg-zinc-100/50 dark:bg-zinc-800/50 px-4 py-2.5 rounded-2xl border border-zinc-200/50 dark:border-zinc-700/50 focus-within:ring-2 focus-within:ring-blue-500/20 transition-all relative" ref={searchRef}>
              <Search className="w-4 h-4 text-zinc-400" />
              <input 
                type="text" 
                placeholder="Buscar chamados..." 
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setIsSearchOpen(true);
                }}
                onFocus={() => setIsSearchOpen(true)}
                className="bg-transparent border-none focus:outline-none text-sm font-medium w-48 xl:w-64 dark:text-white placeholder:text-zinc-400"
              />

              <AnimatePresence>
                {isSearchOpen && searchResults.length > 0 && (
                  <motion.div 
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 10 }}
                    className="absolute top-full left-0 right-0 mt-2 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl shadow-2xl overflow-hidden z-50"
                  >
                    <div className="p-2">
                      {searchResults.map((ticket) => (
                        <button
                          key={ticket.id}
                          onClick={() => {
                            setSelectedTicket(ticket);
                            setIsModalOpen(true);
                            setIsSearchOpen(false);
                            setSearchQuery("");
                          }}
                          className="w-full flex items-center gap-3 p-3 hover:bg-zinc-50 dark:hover:bg-zinc-800 rounded-xl transition-colors text-left group"
                        >
                          <div 
                            className={`w-2 h-2 rounded-full shrink-0 ${!settings.statusColors?.[ticket.status] ? (
                              ticket.status === "Aberto" ? "bg-red-500" :
                              ticket.status === "Em Andamento" ? "bg-yellow-500" :
                              ticket.status === "Resolvido" ? "bg-green-500" :
                              "bg-zinc-400"
                            ) : ""}`}
                            style={settings.statusColors?.[ticket.status] ? { backgroundColor: settings.statusColors[ticket.status] } : {}}
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <p className="text-xs font-bold text-zinc-900 dark:text-white truncate group-hover:text-blue-600 transition-colors">
                                {ticket.title}
                              </p>
                              {ticket.archived && (
                                <span className="px-1 py-0.5 bg-zinc-100 dark:bg-zinc-800 text-zinc-500 text-[8px] font-black rounded uppercase tracking-widest border border-zinc-200 dark:border-zinc-700">
                                  Arquivado
                                </span>
                              )}
                            </div>
                            <p className="text-[10px] text-zinc-400 truncate">
                              #{ticket.id} • {ticket.client}
                            </p>
                          </div>
                          <ChevronRight className="w-4 h-4 text-zinc-300 group-hover:text-blue-500 transition-colors" />
                        </button>
                      ))}
                    </div>
                  </motion.div>
                )}
                {isSearchOpen && searchQuery.trim().length >= 2 && searchResults.length === 0 && (
                  <motion.div 
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 10 }}
                    className="absolute top-full left-0 right-0 mt-2 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-6 text-center z-50"
                  >
                    <p className="text-sm text-zinc-500">Nenhum chamado encontrado para "{searchQuery}"</p>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <div className="flex items-center gap-2 md:gap-3">
              <button 
                onClick={() => setDarkMode(prev => !prev)}
                className="p-2.5 hover:bg-zinc-50 dark:hover:bg-zinc-800 rounded-2xl transition-all text-zinc-500 dark:text-zinc-400"
              >
                {darkMode ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
              </button>
              
              {(userProfile?.role === "admin" || userProfile?.role === "superadmin") && (
                <button 
                  onClick={() => setActiveTab("settings")}
                  className={`p-2.5 rounded-2xl transition-all ${activeTab === "settings" ? "bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400" : "text-zinc-500 hover:bg-zinc-50 dark:hover:bg-zinc-800"}`}
                >
                  <SettingsIcon className="w-5 h-5" />
                </button>
              )}

              <button 
                onClick={handleLogout}
                className="p-2.5 hover:bg-red-50 dark:hover:bg-red-900/10 rounded-2xl transition-all text-red-500"
              >
                <LogOut className="w-5 h-5" />
              </button>

              <div className="h-8 w-px bg-zinc-100 dark:bg-zinc-800 mx-1 hidden md:block"></div>
              <div className="flex items-center gap-3 pl-1">
                <div className="text-right hidden sm:block">
                  <p className="text-sm font-bold text-zinc-900 dark:text-white leading-none mb-1">{userProfile?.displayName}</p>
                  <p className="text-[10px] font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-widest leading-none">{userProfile?.role}</p>
                </div>
                <div className="w-10 h-10 bg-zinc-100 dark:bg-zinc-800 rounded-2xl flex items-center justify-center border border-zinc-200 dark:border-zinc-700">
                  <UserIcon className="w-5 h-5 text-zinc-500" />
                </div>
              </div>
            </div>
          </div>
        </header>

        {/* Content Area */}
        <div 
          className="flex-1 overflow-y-auto p-4 md:p-6 lg:p-8 bg-zinc-50/50 dark:bg-zinc-950/50 custom-scrollbar transition-all duration-300"
          style={{ zoom: zoom }}
        >
          <div className="max-w-full mx-auto space-y-10">
            {activeTab === "settings" ? (
              <SettingsView 
                isAdmin={userProfile?.role === "admin" || userProfile?.role === "superadmin"} 
                userProfile={userProfile}
                company={company}
                settings={settings}
                onUpdateSettings={handleUpdateSettings}
                onRenameClient={handleRenameClient}
                users={users}
                onCreateUser={handleCreateUser}
                onUpdateUser={handleUpdateUser}
                onDeleteUser={handleDeleteUser}
                onMigrateData={handleMigrateData}
                onCreateCompany={handleCreateCompany}
                onUpdateCompany={handleUpdateCompany}
                onDeleteCompany={handleDeleteCompany}
                backups={backups}
                onCreateBackup={handleCreateBackup}
                onRestoreBackup={handleRestoreBackup}
                companies={companies}
                darkMode={darkMode}
                setDarkMode={setDarkMode}
                currentCompanyId={currentCompanyId}
              />
            ) : activeTab === "reports" ? (
              <ReportsView tickets={tickets} darkMode={darkMode} allClients={allClients} />
            ) : activeTab === "schedule" ? (
              <ScheduleView 
                isAdmin={userProfile?.role === "admin" || userProfile?.role === "superadmin"} 
                schedules={schedules}
                onAdd={handleCreateSchedule}
                onDelete={handleDeleteSchedule}
                users={users} 
                tickets={tickets}
                onTicketClick={(ticket) => {
                  setSelectedTicket(ticket);
                  setIsModalOpen(true);
                }}
              />
            ) : (
              <>
                {/* Stats Grid */}
                <div className="flex justify-center">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6 gap-4 md:gap-6 w-full">
                  {[
                    { label: "Total", value: ticketsByTab.filter(t => !t.archived && t.status !== "Resolvido").length, color: "blue", icon: <BarChart3 />, gradient: "from-blue-500/10 to-transparent" },
                    { label: "Em Aberto", value: ticketsByTab.filter(t => t.status === "Aberto" && !t.archived).length, color: "red", icon: <AlertCircle />, gradient: "from-red-500/10 to-transparent", status: "Aberto" as TicketStatus },
                    { label: "Em Andamento", value: ticketsByTab.filter(t => t.status === "Em Andamento" && !t.archived).length, color: "yellow", icon: <Clock />, gradient: "from-yellow-500/10 to-transparent", status: "Em Andamento" as TicketStatus },
                    { label: "Aguardando Cliente", value: ticketsByTab.filter(t => t.status === "Aguardando Cliente" && !t.archived).length, color: "purple", icon: <UserIcon />, gradient: "from-purple-500/10 to-transparent", status: "Aguardando Cliente" as TicketStatus },
                    { label: "Aguardando Terceiros", value: ticketsByTab.filter(t => t.status === "Aguardando Terceiros" && !t.archived).length, color: "orange", icon: <Clock />, gradient: "from-orange-500/10 to-transparent", status: "Aguardando Terceiros" as TicketStatus },
                    { label: "RESOLVIDOS ULTIMOS 2d", value: ticketsByTab.filter(t => {
                      if (t.status !== "Resolvido" || t.archived) return false;
                      const date = getFirestoreDate(t.updatedAt || t.createdAt);
                      if (!date) return false;
                      const twoDaysAgo = subDays(new Date(), 2);
                      return date >= twoDaysAgo;
                    }).length, color: "green", icon: <CheckCircle2 />, gradient: "from-green-500/10 to-transparent", status: "Resolvido" as TicketStatus }
                  ].map((stat, i) => (
                    <motion.button
                      key={stat.label}
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: i * 0.05 }}
                      onClick={() => {
                        if (stat.label === "Total") setStatusFilter("Total");
                        else if (stat.label === "RESOLVIDOS ULTIMOS 2d") setStatusFilter("Resolvido");
                        else if (stat.label === "Em Aberto") setStatusFilter("Aberto");
                        else if (stat.label === "Em Andamento") setStatusFilter("Em Andamento");
                        else if (stat.label === "Aguardando Cliente") setStatusFilter("Aguardando Cliente");
                        else if (stat.label === "Aguardando Terceiros") setStatusFilter("Aguardando Terceiros");
                      }}
                      className={`p-6 rounded-[2rem] border transition-all duration-500 text-left group relative overflow-hidden flex flex-col justify-between h-40 ${
                        (statusFilter === "Total" && stat.label === "Total") ||
                        (statusFilter === "Resolvido" && stat.label === "RESOLVIDOS ULTIMOS 2d") ||
                        (statusFilter === "Aberto" && stat.label === "Em Aberto") ||
                        (statusFilter === "Em Andamento" && stat.label === "Em Andamento") ||
                        (statusFilter === "Aguardando Cliente" && stat.label === "Aguardando Cliente") ||
                        (statusFilter === "Aguardando Terceiros" && stat.label === "Aguardando Terceiros")
                          ? "bg-white dark:bg-zinc-900 border-blue-500 shadow-2xl shadow-blue-500/10 dark:shadow-none ring-1 ring-blue-500/50" 
                          : "bg-white dark:bg-zinc-900 border-zinc-100 dark:border-zinc-800 hover:border-blue-200 dark:hover:border-blue-900 shadow-sm hover:shadow-md"
                      }`}
                    >
                      <div 
                        className={`absolute inset-0 bg-gradient-to-br ${stat.gradient} opacity-0 group-hover:opacity-100 transition-opacity duration-500`} 
                        style={stat.status && settings.statusColors?.[stat.status] ? { backgroundImage: `linear-gradient(to bottom right, ${settings.statusColors[stat.status]}15, transparent)` } : {}}
                      />
                      
                      <div 
                        className={`w-12 h-12 rounded-2xl flex items-center justify-center transition-all group-hover:scale-110 group-hover:rotate-3 duration-500 relative z-10 ${
                          !stat.status || !settings.statusColors?.[stat.status] ? (
                            stat.color === "blue" ? "bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400" :
                            stat.color === "green" ? "bg-green-50 dark:bg-green-900/20 text-green-600 dark:text-green-400" :
                            stat.color === "red" ? "bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400" :
                            stat.color === "yellow" ? "bg-yellow-50 dark:bg-yellow-900/20 text-yellow-600 dark:text-yellow-400" :
                            stat.color === "purple" ? "bg-purple-50 dark:bg-purple-900/20 text-purple-600 dark:text-purple-400" :
                            stat.color === "orange" ? "bg-orange-50 dark:bg-orange-900/20 text-orange-600 dark:text-orange-400" :
                            "bg-indigo-50 dark:bg-indigo-900/20 text-indigo-600 dark:text-indigo-400"
                          ) : ""
                        }`}
                        style={stat.status && settings.statusColors?.[stat.status] ? { backgroundColor: `${settings.statusColors[stat.status]}20`, color: settings.statusColors[stat.status] } : {}}
                      >
                        <div className="w-6 h-6">
                          {stat.icon}
                        </div>
                      </div>

                      <div className="relative z-10">
                        <p className="text-4xl font-black text-zinc-900 dark:text-white tracking-tighter leading-none mb-1">{stat.value}</p>
                        <p className="text-[10px] font-bold text-zinc-400 dark:text-zinc-500 uppercase tracking-widest">{stat.label}</p>
                      </div>
                    </motion.button>
                  ))}
                </div>
              </div>

                {/* View Controls & Filters */}
                <div className="flex justify-center">
                  <div className="flex flex-wrap items-center justify-between gap-6 bg-white dark:bg-zinc-900 p-4 rounded-[2.5rem] border border-zinc-100 dark:border-zinc-800 shadow-sm w-full">
                    <div className="flex flex-wrap items-center gap-6">
                      {/* View Toggle */}
                      <div className="flex items-center gap-1 p-1 bg-zinc-50 dark:bg-zinc-800 rounded-2xl border border-zinc-100 dark:border-zinc-700">
                        <button 
                          onClick={() => setViewMode("kanban")}
                          className={`px-5 py-2 rounded-xl text-xs font-bold transition-all ${viewMode === "kanban" ? "bg-blue-600 text-white shadow-lg shadow-blue-200 dark:shadow-none" : "text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-700"}`}
                        >
                          Kanban
                        </button>
                        <button 
                          onClick={() => setViewMode("list")}
                          className={`px-5 py-2 rounded-xl text-xs font-bold transition-all ${viewMode === "list" ? "bg-blue-600 text-white shadow-lg shadow-blue-200 dark:shadow-none" : "text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-700"}`}
                        >
                          Lista
                        </button>
                      </div>

                      <div className="h-8 w-px bg-zinc-100 dark:bg-zinc-800 hidden md:block"></div>

                      {/* Filters */}
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2 mr-2">
                          <Filter className="w-4 h-4 text-zinc-400" />
                          <span className="text-[10px] font-black text-zinc-400 dark:text-zinc-500 uppercase tracking-widest">Filtros:</span>
                        </div>
                        
                        <select 
                          value={clientFilter}
                          onChange={(e) => { setClientFilter(e.target.value as any); setCurrentPage(1); }}
                          className="bg-zinc-50 dark:bg-zinc-800 border border-zinc-100 dark:border-zinc-700 rounded-xl px-3 py-2 text-xs font-bold text-zinc-600 dark:text-zinc-300 focus:outline-none focus:ring-2 focus:ring-blue-500/20 transition-all"
                        >
                          <option value="Todos">Todos Clientes</option>
                          {visibleClients.map(c => <option key={c} value={c}>{c}</option>)}
                        </select>

                        <select 
                          value={responsibleFilter}
                          onChange={(e) => { setResponsibleFilter(e.target.value); setCurrentPage(1); }}
                          className="bg-zinc-50 dark:bg-zinc-800 border border-zinc-100 dark:border-zinc-700 rounded-xl px-3 py-2 text-xs font-bold text-zinc-600 dark:text-zinc-300 focus:outline-none focus:ring-2 focus:ring-blue-500/20 transition-all"
                        >
                          <option value="Todos">Todos Responsáveis</option>
                          {Array.from(new Set(tickets.map(t => t.responsible).filter(Boolean))).sort().map(r => (
                            <option key={r} value={r}>{r}</option>
                          ))}
                        </select>

                        <select 
                          value={categoryFilter}
                          onChange={(e) => { setCategoryFilter(e.target.value); setCurrentPage(1); }}
                          className="bg-zinc-50 dark:bg-zinc-800 border border-zinc-100 dark:border-zinc-700 rounded-xl px-3 py-2 text-xs font-bold text-zinc-600 dark:text-zinc-300 focus:outline-none focus:ring-2 focus:ring-blue-500/20 transition-all"
                        >
                          <option value="Todos">Todas Categorias</option>
                          {allCategories.map(c => <option key={c} value={c}>{c}</option>)}
                        </select>

                        <div className="flex items-center gap-2 ml-2">
                          <span className="text-[10px] font-black text-zinc-400 dark:text-zinc-500 uppercase tracking-widest">Ordenar:</span>
                          <select 
                            value={sortBy}
                            onChange={(e) => setSortBy(e.target.value as any)}
                            className="bg-zinc-50 dark:bg-zinc-800 border border-zinc-100 dark:border-zinc-700 rounded-xl px-3 py-2 text-xs font-bold text-zinc-600 dark:text-zinc-300 focus:outline-none focus:ring-2 focus:ring-blue-500/20 transition-all"
                          >
                            <option value="createdAt">Criação</option>
                            <option value="updatedAt">Atualização</option>
                            <option value="priority">Prioridade</option>
                          </select>
                          <button 
                            onClick={() => setSortOrder(prev => prev === "asc" ? "desc" : "asc")}
                            className="p-2 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-xl transition-colors text-zinc-500"
                            title={sortOrder === "asc" ? "Crescente" : "Decrescente"}
                          >
                            <ArrowUpDown className={`w-4 h-4 transition-transform ${sortOrder === "desc" ? "rotate-180" : ""}`} />
                          </button>
                        </div>

                        <div className="flex items-center gap-2 ml-2">
                          <span className="text-[10px] font-black text-zinc-400 dark:text-zinc-500 uppercase tracking-widest">Exibir:</span>
                          <select 
                            value={itemsPerPage}
                            onChange={(e) => { setItemsPerPage(parseInt(e.target.value)); setCurrentPage(1); }}
                            className="bg-zinc-50 dark:bg-zinc-800 border border-zinc-100 dark:border-zinc-700 rounded-xl px-3 py-2 text-xs font-bold text-zinc-600 dark:text-zinc-300 focus:outline-none focus:ring-2 focus:ring-blue-500/20 transition-all"
                          >
                            <option value={15}>15</option>
                            <option value={50}>50</option>
                            <option value={100}>100</option>
                          </select>
                        </div>

                        <div className="flex items-center gap-2 ml-4">
                          <button
                            onClick={() => setShowArchived(!showArchived)}
                            className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all border ${
                              showArchived 
                                ? "bg-amber-500 border-amber-500 text-white shadow-lg shadow-amber-500/20" 
                                : "bg-zinc-50 dark:bg-zinc-800 border-zinc-100 dark:border-zinc-700 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-700"
                            }`}
                          >
                            {showArchived ? "Ver Ativos" : "Ver Arquivados"}
                          </button>
                        </div>
                      </div>
                    </div>

                    <button 
                      onClick={() => {
                        setSelectedTicket(null);
                        setIsModalOpen(true);
                      }}
                      className="bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 font-bold py-3 px-6 rounded-2xl hover:scale-[1.02] active:scale-[0.98] transition-all shadow-xl shadow-zinc-200 dark:shadow-none flex items-center justify-center gap-2 text-sm"
                    >
                      <Plus className="w-4 h-4" />
                      Novo Chamado
                    </button>
                  </div>
                </div>

                {/* Main View */}
                <div className="flex justify-center w-full">
                  <div className="min-h-[600px] flex flex-col gap-6 w-full">
                    {viewMode === "kanban" ? (
                      <KanbanBoard 
                        tickets={filteredTickets} 
                        onTicketClick={(ticket) => {
                          setSelectedTicket(ticket);
                          setIsModalOpen(true);
                        }}
                        onStatusChange={handleUpdateTicket}
                        settings={settings}
                      />
                    ) : (
                      <>
                        <TicketList 
                          tickets={paginatedTickets} 
                          onTicketClick={(ticket) => {
                            setSelectedTicket(ticket);
                            setIsModalOpen(true);
                          }}
                          settings={settings}
                        />
                      
                      {/* Pagination Controls */}
                      {totalPages > 1 && (
                        <div className="flex items-center justify-center gap-4 mt-8 pb-4">
                          <button 
                            disabled={currentPage === 1}
                            onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                            className="flex items-center gap-2 px-4 py-2 rounded-xl border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 font-bold text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-30 transition-all"
                          >
                            <ChevronRight className="w-4 h-4 rotate-180" />
                            Anterior
                          </button>
                          
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-black text-zinc-400 uppercase tracking-widest">
                              Página
                            </span>
                            <span className="w-8 h-8 flex items-center justify-center bg-blue-600 text-white rounded-lg text-xs font-black shadow-lg shadow-blue-500/20">
                              {currentPage}
                            </span>
                            <span className="text-xs font-black text-zinc-400 uppercase tracking-widest">
                              de {totalPages}
                            </span>
                          </div>

                          <button 
                            disabled={currentPage === totalPages}
                            onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                            className="flex items-center gap-2 px-4 py-2 rounded-xl border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 font-bold text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-30 transition-all"
                          >
                            Próximo
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </main>

      <AnimatePresence>
        {isModalOpen && (
          <TicketModal 
            isOpen={isModalOpen}
            onClose={() => setIsModalOpen(false)}
            ticket={selectedTicket}
            onCreate={handleCreateTicket}
            onUpdate={handleUpdateTicket}
            onDelete={handleDeleteTicket}
            user={userProfile}
            activeClient={!["dashboard", "reports", "settings", "schedule"].includes(activeTab) ? activeTab : undefined}
            clientResponsibles={settings.clientResponsibles}
            allClients={visibleClients}
            allCategories={allCategories}
            settings={settings}
            users={users}
          />
        )}
      </AnimatePresence>
    </div>
    </ErrorBoundary>
  );
}
