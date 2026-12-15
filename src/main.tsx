import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { LanguageProvider } from './context/LanguageContext.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <LanguageProvider>
    <ErrorBoundary
      title="Error al cargar la aplicación"
      description="Se ha producido un fallo inesperado durante el arranque. Puedes reintentar o limpiar la caché local de idioma y navegación."
      showResetCache={true}
    >
      <App />
    </ErrorBoundary>
  </LanguageProvider>
);
