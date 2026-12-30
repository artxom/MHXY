import { Loader2 } from 'lucide-react';
import { AppProvider, useApp } from '@/store/AppContext';
import { Sidebar } from '@/components/Sidebar';
import { CreateSquadModal } from '@/components/CreateSquadModal';
import { ToastContainer } from '@/components/ToastContainer';
import { ImportPage } from '@/pages/ImportPage';
import { SquadPage } from '@/pages/SquadPage';
import { CharactersPage } from '@/pages/CharactersPage';
import { AdvisorPage } from '@/pages/AdvisorPage';
import { WorkspacePage } from '@/pages/WorkspacePage';
import { StallMonitorPage } from '@/pages/StallMonitorPage';
import { CbgGoldPage } from '@/pages/CbgGoldPage';
import { SettingsPage } from '@/pages/SettingsPage';

function AppShell() {
  const { activePage, loadingInitial } = useApp();

  const renderPage = () => {
    switch (activePage) {
      case 'import':
        return <ImportPage />;
      case 'squad':
        return <SquadPage />;
      case 'characters':
        return <CharactersPage />;
      case 'advisor':
        return <AdvisorPage />;
      case 'workspace':
        return <WorkspacePage />;
      case 'stall-monitor':
        return <StallMonitorPage />;
      case 'cbg-gold':
        return <CbgGoldPage />;
      case 'settings':
        return <SettingsPage />;
    }
  };

  return (
    <div
      className="h-screen w-screen flex overflow-hidden"
      style={{ backgroundColor: 'var(--app-bg)', color: 'var(--app-text)' }}
    >
      <Sidebar />

      <main
        className={`flex-1 min-w-0 h-full ${
          activePage === 'advisor' ? 'overflow-hidden' : 'overflow-y-auto'
        }`}
      >
        {loadingInitial ? (
          <div className="h-full flex items-center justify-center gap-2.5 text-sm app-muted">
            <Loader2 className="h-5 w-5 animate-spin text-blue-500" />
            <span>正在初始化本地档案与同步工作区...</span>
          </div>
        ) : (
          renderPage()
        )}
      </main>

      <CreateSquadModal />
      <ToastContainer />
    </div>
  );
}

export function App() {
  return (
    <AppProvider>
      <AppShell />
    </AppProvider>
  );
}

export default App;
