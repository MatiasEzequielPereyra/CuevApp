import type { ReactNode } from "react";
import Link from "next/link";
import { StudentNoticeRefresh } from "@/components/notifications/student-notice-refresh";
import { SessionRefresh } from "@/components/access/session-refresh";
import { BrandMark } from "@/components/brand/brand-mark";
import { StudentAccountMenu } from "./student-account-menu";
import { StudentIcon, type StudentIconName } from "./student-icon";

type StudentSection = "cuenta" | "rutina" | "membresia" | "notificaciones" | "perfil";

const navigation: { href: string; label: string; name?: string; section: StudentSection; icon: StudentIconName }[] = [
  { href: "/mi-rutina", label: "Rutina", name: "Rutina de entrenamiento", section: "rutina", icon: "dumbbell" },
  { href: "/mi-membresia", label: "Cuotas", name: "Cuotas · Mi Membresía", section: "membresia", icon: "wallet" },
  { href: "/cuenta", label: "Inicio", section: "cuenta", icon: "home" },
  { href: "/notificaciones", label: "Avisos", name: "Avisos y notificaciones", section: "notificaciones", icon: "bell" },
  { href: "/mi-perfil", label: "Mi cuenta", section: "perfil", icon: "user" },
];

export function StudentPageHeading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="student-page-heading">
      <h1>{title}</h1>
      {children}
    </header>
  );
}

export function StudentShell({ children, active = "cuenta", unread = null }: { children: ReactNode; active?: StudentSection; unread?: number | null }) {
  return (
    <div className="dashboard student-dashboard">
      <SessionRefresh />
      <StudentNoticeRefresh />
      <a className="skip-link" href="#contenido">Saltar al contenido</a>
      <header className="student-topbar">
        <div className="student-topbar-inner">
          <Link className="student-brand" href="/cuenta" aria-label="CUEVA, inicio">
            <BrandMark size={46} decorative />
          </Link>
          <nav className="student-routine-nav" aria-label="Navegación del alumno">
            {navigation.map(item => (
              <Link key={item.section} href={item.href} aria-label={item.section === "notificaciones" && unread !== null ? `Avisos, ${unread} sin leer` : item.name}
                className={item.section === "cuenta" ? "student-mobile-home" : item.section === "perfil" ? "student-mobile-profile" : undefined}
                aria-current={active === item.section ? "page" : undefined}>
                <span className="student-nav-icon">
                  <StudentIcon name={item.icon} />
                  {item.section === "notificaciones" && unread !== null && unread > 0 && (
                    <span className="student-nav-unread" aria-hidden="true">{Math.min(unread, 50)}</span>
                  )}
                </span>
                {item.section === "cuenta" && (
                  <span className="student-home-brand" aria-hidden="true"><BrandMark size={54} decorative /></span>
                )}
                <span>{item.label}</span>
              </Link>
            ))}
          </nav>
          <StudentAccountMenu profileActive={active === "perfil"} />
        </div>
      </header>
      <main className="dash-main student-main" id="contenido" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
