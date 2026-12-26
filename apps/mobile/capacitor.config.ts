import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.yijing.divination',
  appName: '易道卷宗',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor'
  },
  android: {
    adjustMarginsForEdgeToEdge: 'auto',
    allowMixedContent: false
  },
  ios: {
    contentInset: 'always',
    scrollEnabled: true
  },
  plugins: {
    CapacitorHttp: {
      enabled: true
    },
    StatusBar: {
      overlaysWebView: false,
      style: 'DEFAULT'
    },
    Preferences: {
      group: 'com.yijing.divination.preferences'
    },
    CapacitorSQLite: {
      iosDatabaseLocation: 'Library/CapacitorDatabase',
      iosIsEncryption: true,
      iosKeychainPrefix: 'yijing_divination',
      iosBiometric: {
        biometricAuth: false
      },
      androidIsEncryption: true,
      androidBiometric: {
        biometricAuth: false
      }
    }
  }
};

export default config;
