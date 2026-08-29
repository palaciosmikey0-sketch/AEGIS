import { ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useGetIBKRConfig } from "@workspace/api-client-react";
import { 
  Activity, 
  BarChart2, 
  Briefcase, 
  Settings, 
  Terminal, 
  LayoutDashboard, 
  ListOrdered,
  LineChart
} from "lucide-react";

export default function Layout({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const { data: ibkr } = useGetIBKRConfig({
    query: {
      queryKey: ["ibkr-config-layout"],
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
    },
  });

  const links = [
    { href: "/", label: "Dashboard", icon: LayoutDashboard },
    { href: "/positions", label: "Positions", icon: Briefcase },
    { href: "/orders", label: "Orders", icon: ListOrdered },
    { href: "/strategies", label: "Strategies", icon: Activity },
    { href: "/watchlist", label: "Watchlist", icon: BarChart2 },
    { href: "/performance", label: "Performance", icon: LineChart },
    { href: "/command", label: "Command", icon: Terminal },
    { href: "/config", label: "Config", icon: Settings },
  ];

  return (
    <div className="flex h-screen w-full bg-background text-foreground overflow-hidden">
      <aside className="w-64 border-r border-border bg-card flex flex-col">
        <div className="h-16 flex items-center px-6 border-b border-border">
          <div className="flex items-center gap-2 text-primary font-bold text-lg tracking-tight">
            <Activity className="h-6 w-6" />
            <span>AEGIS TRADING</span>
          </div>
        </div>
        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-1">
          {links.map((link) => {
            const active = location === link.href;
            const Icon = link.icon;
            return (
              <Link 
                key={link.href} 
                href={link.href}
                className={`flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                  active 
                    ? "bg-primary/10 text-primary" 
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                <Icon className="h-4 w-4" />
                {link.label}
              </Link>
            );
          })}
        </nav>
      </aside>
      <main className="flex-1 flex flex-col overflow-hidden">
        <header className="h-16 border-b border-border bg-card flex items-center justify-between px-6">
          <div className="flex items-center gap-4 text-sm text-muted-foreground">
            <span className="flex items-center gap-2">
              <span className={`h-2 w-2 rounded-full ${ibkr?.connected ? "bg-green-500 animate-pulse" : "bg-yellow-500"}`}></span>
              {ibkr?.mode === "live" ? "LIVE" : "PAPER"}
              {!ibkr?.connected && <span className="text-xs text-yellow-500/80">(offline)</span>}
            </span>
          </div>
        </header>
        <div className="flex-1 overflow-auto p-6">
          {children}
        </div>
      </main>
    </div>
  );
}
