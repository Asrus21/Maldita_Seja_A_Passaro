/** Limita quantas tarefas assíncronas rodam ao mesmo tempo. */
export function limitador(max: number) {
  let ativos = 0;
  const fila: (() => void)[] = [];
  const proximo = () => {
    if (ativos >= max || !fila.length) return;
    ativos++;
    fila.shift()!();
  };
  return function executar<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      fila.push(() => {
        fn().then(resolve, reject).finally(() => {
          ativos--;
          proximo();
        });
      });
      proximo();
    });
  };
}
