const fs = require('fs')
const path = require('path')

// Push (FCM) hanya diaktifkan jika google-services.json dari Firebase ada di folder ini; tanpa itu build tetap jalan.
module.exports = ({ config }) => {
  const googleServices = path.join(__dirname, 'google-services.json')
  if (fs.existsSync(googleServices)) {
    config.android = { ...config.android, googleServicesFile: './google-services.json' }
  }
  return config
}
