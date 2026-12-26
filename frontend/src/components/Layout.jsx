import { useState } from 'react';
import Sidebar from './Sidebar';
import Topbar from './Topbar';
import Icon from './Icon';

export default function Layout({ activePage, activeTitle, onSelectPage, profile, onLogout, children }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  return (
    <div className="app-shell">
      <Sidebar
        activePage={activePage}
        onSelect={onSelectPage}
        profile={profile}
        role={profile?.role}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onLogout={onLogout}
      />
      <div className="app-main">
        <Topbar
          title={activeTitle}
          profile={profile}
          onMenuClick={() => setSidebarOpen(true)}
          onLogout={onLogout}
        />
        <div className="shared-banner" role="status">
          <Icon name="info" size={15} />
          <span>
            Shared training dataset. Changes are saved for everyone using this demo.
            {profile?.role === 'accounts'
              ? ' You are signed in as Accounts (read-only access).'
              : ''}
          </span>
        </div>
        <main key={activePage} className="page-content page-enter">
          {children}
        </main>
      </div>
    </div>
  );
}
