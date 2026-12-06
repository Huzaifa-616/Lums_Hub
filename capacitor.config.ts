import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'pk.lums.hub',
  appName: 'LUMS Hub',
  webDir: 'out/renderer',
  android: {
    allowMixedContent: true
  },
  ios: {
    contentInset: 'never',
    preferredContentMode: 'mobile',
    backgroundColor: '#fafafa',
    allowsLinkPreview: true
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'disable'
    },
    CapacitorHttp: {
      enabled: true
    },
    CapacitorCookies: {
      enabled: true
    }
  }
}

export default config
