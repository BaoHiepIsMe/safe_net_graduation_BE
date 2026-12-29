// Loaded into the API by portal-server.mjs before anything else: what would
// be mailed goes to the parent process instead, never to a mail server.
const nodemailer = require('nodemailer');

nodemailer.createTransport = () => ({
  sendMail: (mail) =>
    new Promise((resolve, reject) =>
      process.send(
        { to: mail.to.address, subject: mail.subject, text: mail.text },
        (error) => (error ? reject(error) : resolve({})),
      ),
    ),
});
