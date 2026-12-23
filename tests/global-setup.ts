import { MongoBinary } from 'mongodb-memory-server';

// Fetch the test database once. Test files run side by side, and on a clean machine they clash over the download.
export default async (): Promise<void> => {
  await MongoBinary.getPath();
};
