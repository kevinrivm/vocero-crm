"use client";

import { useCallback, useState } from "react";
import { useCargar } from "@/components/use-cargar";
import { systemText, type MessageKey } from "@/lib/i18n";
import { useI18n } from "@/components/i18n-provider";
import { UserPlus } from "lucide-react";
import { ContactAvatar } from "@/components/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Member = {
  id: string;
  role: string;
  name: string;
  email: string;
  createdAt: string;
};

const ROLES: Record<string, MessageKey> = {
  owner: "Propietario",
  admin: "Administrador",
  member: "Miembro",
};

/** Dar de alta y cambiar roles es del propietario; los demás ven la lista. */
export function TeamClient({ esPropietario = false }: { esPropietario?: boolean }) {
  const { t: tr } = useI18n();

  const [members, setMembers] = useState<Member[]>([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [tempPassword, setTempPassword] = useState("");
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [cambiando, setCambiando] = useState<string | null>(null);
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);

  const refetch = useCallback(async () => {
    const res = await fetch("/api/settings/team").catch(() => null);
    if (!res?.ok) return;
    const data = (await res.json()) as { members: Member[] };
    setMembers(data.members);
  }, []);

  useCargar(refetch);

  function generatePassword() {
    const alphabet =
      "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = new Uint32Array(14);
    crypto.getRandomValues(bytes);
    setTempPassword(
      Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")
    );
  }

  async function cambiarRol(m: Member, role: "admin" | "member") {
    setCambiando(m.id);
    setAviso(null);
    const res = await fetch(`/api/settings/team/${m.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role }),
    }).catch(() => null);
    if (res?.ok) {
      setMembers((lista) => lista.map((x) => (x.id === m.id ? { ...x, role } : x)));
      setAviso({ ok: true, texto: tr("Listo, el cambio ya vale. Si esa persona tiene Vocero abierto, que recargue la página.") });
    } else {
      const data = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      setAviso({ ok: false, texto: systemText(tr.locale, data?.error?.message ?? tr("No se pudo cambiar el rol")) });
    }
    setCambiando(null);
  }

  async function create() {
    setSaving(true);
    setError(null);
    setCreated(null);
    const res = await fetch("/api/settings/team", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, email, password: tempPassword }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      const data = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      setError(data?.error?.message ?? tr("No se pudo crear la cuenta"));
      return;
    }
    setCreated({ email, password: tempPassword });
    setName("");
    setEmail("");
    setTempPassword("");
    void refetch();
  }

  return (
    <div className="max-w-2xl space-y-6">
      {esPropietario && <Card>
        <CardHeader>
          <CardTitle>{tr("Crear cuenta de equipo")}</CardTitle>
          <CardDescription>
            {tr("Sin correos ni invitaciones: comparte tú mismo la contraseña temporal con tu compañero (se muestra UNA sola vez).")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="team-name">{tr("Nombre")}</Label>
              <Input
                id="team-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="team-email">{tr("Correo")}</Label>
              <Input
                id="team-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="team-password">{tr("Contraseña temporal")}</Label>
            <div className="flex gap-2">
              <Input
                id="team-password"
                value={tempPassword}
                onChange={(e) => setTempPassword(e.target.value)}
                placeholder={tr("mínimo 8 caracteres")}
              />
              <Button variant="outline" onClick={generatePassword}>
                {tr("Generar")}</Button>
            </div>
          </div>
          {error && <p className="text-sm text-destructive">{systemText(tr.locale, error)}</p>}
          {created && (
            <div className="rounded-md border border-success-soft bg-success-tint p-3 text-sm">
              <p className="font-medium text-success-text">{tr("Cuenta creada ✓")}</p>
              <p className="mt-1 text-success-text opacity-90">
                {tr("Comparte estos datos ahora (no se volverán a mostrar):")}<br />
                <code>{created.email}</code> {tr(" · contraseña")}{" "}
                <code>{created.password}</code>
              </p>
            </div>
          )}
          <Button
            disabled={
              saving || !name.trim() || !email.trim() || tempPassword.length < 8
            }
            onClick={() => void create()}
          >
            <UserPlus className="h-4 w-4" />
            {saving ? tr("Creando…") : tr("Crear cuenta")}
          </Button>
        </CardContent>
      </Card>}

      <div className="space-y-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {tr("Miembros")}</p>
        <p className="text-sm text-text-2">
          {tr("Un administrador puede cambiar la configuración: el agente, WhatsApp, la IA, la agenda y las plantillas. La marca, los demás canales y este equipo son solo del propietario.")}</p>
        {aviso && (
          <p role="status" className={`text-sm ${aviso.ok ? "text-success-text" : "text-destructive"}`}>
            {aviso.texto}
          </p>
        )}
        {members.map((m) => (
          <div
            key={m.id}
            data-miembro={m.email}
            className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-3"
          >
            <ContactAvatar name={m.name} seed={m.id} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{m.name}</p>
              <p className="truncate text-xs text-muted-foreground">{m.email}</p>
            </div>
            <Badge variant={m.role === "owner" ? "default" : "secondary"}>
              {tr(ROLES[m.role] ?? "Miembro")}
            </Badge>
            {esPropietario && m.role !== "owner" && (
              <Button
                variant="outline"
                size="sm"
                className="w-full sm:w-auto"
                disabled={cambiando !== null}
                onClick={() => void cambiarRol(m, m.role === "admin" ? "member" : "admin")}
              >
                {m.role === "admin" ? tr("Quitar administrador") : tr("Hacer administrador")}
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
