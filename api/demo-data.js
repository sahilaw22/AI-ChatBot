const demo = require('./demo-data.json');

module.exports = (req, res) => {
  res.status(200).json(demo);
};
