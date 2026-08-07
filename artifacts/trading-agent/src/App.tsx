import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEffect } from "react";
import Layout from "./components/Layout";
import Dashboard from "./pages/Dashboard";
import Positions from "./pages/Positions";
import Orders from "./pages/Orders";
import Strategies from "./pages/Strategies";
import Backtest from "./pages/Backtest";
import Watchlist from "./pages/Watchlist";
import Performance from "./pages/Performance";
import Market from "./pages/Market";
import Config from "./pages/Config";
import Command from "./pages/Command";
import NotFound from "./pages/not-found";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 5000,
    },
  },
});

function Router() {
  return (
    <Layout>
      <Switch>
        <Route path="/" component={Dashboard} />
        <Route path="/positions" component={Positions} />
        <Route path="/orders" component={Orders} />
        <Route path="/strategies" component={Strategies} />
        <Route path="/strategies/:id/backtest" component={Backtest} />
        <Route path="/watchlist" component={Watchlist} />
        <Route path="/performance" component={Performance} />
        <Route path="/market/:symbol" component={Market} />
        <Route path="/config" component={Config} />
        <Route path="/command" component={Command} />
        <Route component={NotFound} />
      </Switch>
    </Layout>
  );
}

function App() {
  useEffect(() => {
    document.documentElement.classList.add("dark");
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
