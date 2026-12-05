// Carregado no <head> para aplicar o tema antes da primeira pintura.
type Tema = 'claro' | 'escuro' | 'sistema';
const salvo = (localStorage.getItem('tema') as Tema | null) ?? 'sistema';
const escuro = salvo === 'escuro' || (salvo === 'sistema' && window.matchMedia('(prefers-color-scheme: dark)').matches);
document.documentElement.setAttribute('data-theme', escuro ? 'dark' : 'light');
