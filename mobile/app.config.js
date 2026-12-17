const fs = require('fs')
const path = require('path')

// Push (FCM) hanya diaktifkan jika google-services.json dari Firebase ada di folder ini.
// Tanpa file itu, modul notifikasi tidak ikut dipasang agar aplikasi tidak crash saat dibuka.
module.exports = ({ config }) => {
  const googleServices = path.join(__dirname, 'google-services.json')
  const pushEnabled = fs.existsSync(googleServices)
  if (pushEnabled) {
    config.android = { ...config.android, googleServicesFile: './google-services.json' }
    config.plugins = [...(config.plugins ?? []), 'expo-notifications']
  }
  config.extra = { ...config.extra, pushEnabled }
  return config
}
