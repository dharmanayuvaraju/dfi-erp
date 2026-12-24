import { useCallback, useEffect, useState } from 'react';
import { AuthProvider } from './context/AuthContext';
import { useAuth } from './context/useAuth';
import { ToastProvider } from './context/ToastContext';
import { useToast } from './context/useToast';
import { ALL_NAV_ITEMS, getNavItemById } from './constants/navigation';
import { canRoleAccess } from './constants/roles';
import Layout from './components/Layout';
import AccessDenied from './components/AccessDenied';
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';
import ItemsPage from './pages/ItemsPage';
import SuppliersPage from './pages/SuppliersPage';
import ProcurementPage from './pages/ProcurementPage';
import GrnPage from './pages/GrnPage';
import IqcPage from './pages/IqcPage';
import RawStockPage from './pages/RawStockPage';
import RejectionsPage from './pages/RejectionsPage';
import BomPage from './pages/BomPage';
import ProductionPage from './pages/ProductionPage';
import MrPage from './pages/MrPage';
import MaterialIssuePage from './pages/MaterialIssuePage';
import FinishedGoodsPage from './pages/FinishedGoodsPage';
import DispatchPage from './pages/DispatchPage';
import ReportsPage from './pages/ReportsPage';
import TrainingPage from './pages/TrainingPage';
import AdminPage from './pages/AdminPage';
import ModulePlaceholderPage from './pages/ModulePlaceholderPage';
import StartupSplash from './components/StartupSplash';

// Friendly URL hash mapping (e.g. #/purchase-orders, #/grn, #/finished-goods)
const SLUG_TO_ID = {
  dashboard: 'dashboard',
  items: 'items',
  suppliers: 'suppliers',
  'purchase-orders': 'procurement',
  procurement: 'procurement',
  bom: 'bom',
  grn: 'grn',
  iqc: 'iqc',
  'raw-stock': 'raw-stock',
  rejections: 'rejections',
  production: 'production',
  mr: 'mr',
  'material-issue': 'material-issue',
  'finished-goods': 'finished-goods',
  dispatch: 'dispatch',
  reports: 'reports',
  training: 'training',
  admin: 'admin',
};

const ID_TO_SLUG = {
  procurement: 'purchase-orders',
};

function readPageFromHash() {
  const raw = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
  if (!raw) return 'dashboard';
  const mapped = SLUG_TO_ID[raw];
  if (mapped && ALL_NAV_ITEMS.some((i) => i.id === mapped)) {
    return mapped;
  }
  return 'dashboard';
}

function writeHashForPage(pageId) {
  const slug = ID_TO_SLUG[pageId] || pageId;
  const target = `#/${slug}`;
  if (window.location.hash !== target) {
    window.location.hash = target;
  }
}

function ErpAppShell() {
  const { firebaseUser, profile, role, loading, logout } = useAuth();
  const { showToast } = useToast();
  const [activePage, setActivePage] = useState(readPageFromHash);

  useEffect(() => {
    const onHashChange = () => setActivePage(readPageFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const navigate = useCallback((pageId) => {
    setActivePage(pageId);
    writeHashForPage(pageId);
  }, []);

  if (loading) {
    return (
      <div className="fullscreen-loader app-fade-in">
        <div className="spinner-lg" />
        <p className="muted">Connecting to Firebase Cloud...</p>
      </div>
    );
  }

  if (!firebaseUser || !profile) {
    return <LoginPage />;
  }

  const currentModule = getNavItemById(activePage);
  const allowed = canRoleAccess(role, currentModule.allowedRoles);

  async function handleLogout() {
    await logout();
    navigate('dashboard');
    showToast('Signed out from training session.', 'info');
  }

  function renderPage() {
    switch (currentModule.id) {
      case 'dashboard':
        return <DashboardPage onNavigate={navigate} />;
      case 'items':
        return <ItemsPage />;
      case 'suppliers':
        return <SuppliersPage />;
      case 'procurement':
        return <ProcurementPage />;
      case 'grn':
        return <GrnPage />;
      case 'iqc':
        return <IqcPage />;
      case 'raw-stock':
        return <RawStockPage />;
      case 'rejections':
        return <RejectionsPage />;
      case 'bom':
        return <BomPage />;
      case 'production':
        return <ProductionPage />;
      case 'mr':
        return <MrPage />;
      case 'material-issue':
        return <MaterialIssuePage />;
      case 'finished-goods':
        return <FinishedGoodsPage />;
      case 'dispatch':
        return <DispatchPage />;
      case 'reports':
        return <ReportsPage />;
      case 'training':
        return <TrainingPage onNavigate={navigate} />;
      case 'admin':
        return <AdminPage />;
      default:
        return (
          <ModulePlaceholderPage
            moduleItem={currentModule}
            onBack={() => navigate('dashboard')}
          />
        );
    }
  }

  return (
    <Layout
      activePage={activePage}
      activeTitle={currentModule.label}
      onSelectPage={navigate}
      profile={profile}
      onLogout={handleLogout}
    >
      {!allowed ? (
        <AccessDenied
          moduleItem={currentModule}
          currentRole={role}
          onBack={() => navigate('dashboard')}
        />
      ) : (
        renderPage()
      )}
    </Layout>
  );
}

export default function App() {
  const [splashId, setSplashId] = useState(1);
  const [showSplash, setShowSplash] = useState(true);

  const triggerSplash = useCallback(() => {
    setSplashId((n) => n + 1);
    setShowSplash(true);
  }, []);

  return (
    <ToastProvider>
      <AuthProvider onAuthTransition={triggerSplash}>
        {showSplash && (
          <StartupSplash key={splashId} onDone={() => setShowSplash(false)} />
        )}
        <div className="app-fade-in">
          <ErpAppShell />
        </div>
      </AuthProvider>
    </ToastProvider>
  );
}
