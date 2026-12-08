import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'dev.pocketdeck.app',
  appName: 'PocketDeck',
  webDir: 'dist',
  backgroundColor: '#faf6f3',
  server: {
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#faf6f3',
  },
  plugins: {
    LocalNotifications: {
      iconColor: '#4d669e',
    },
  },
};

export default config;
