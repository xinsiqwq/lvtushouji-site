import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { installChunkLoadRecoveryListener } from './lib/chunk-recovery';
import './styles/global.css';

installChunkLoadRecoveryListener();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
