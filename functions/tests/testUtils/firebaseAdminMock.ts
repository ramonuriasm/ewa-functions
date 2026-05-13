// testUtils/firebaseAdminMock.ts
export function createFirestoreChainMock(getResult: jest.Mock) {
  type Chain = {
    where: jest.Mock;
    limit: jest.Mock;
    orderBy: jest.Mock;
    get: jest.Mock;
    doc: jest.Mock;
    set: jest.Mock;
    update: jest.Mock;
    // agrega más métodos si los usas
  };
  const chain = {} as Chain;
  chain.where = jest.fn(() => chain);
  chain.limit = jest.fn(() => chain);
  chain.orderBy = jest.fn(() => chain);
  chain.get = jest.fn(getResult);
  chain.doc = jest.fn(() => chain);
  chain.set = jest.fn();
  chain.update = jest.fn();
  // agrega más métodos si los usas
  return chain;
}
